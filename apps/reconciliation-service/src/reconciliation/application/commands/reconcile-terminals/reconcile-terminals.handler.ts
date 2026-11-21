import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import { SERVICE_CONFIG, type ReconciliationConfig } from '@ibanking/runtime/config';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { ReconciliationPage } from '../../../domain/entities/reconciliation-page.entity';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from '../../ports/repositories/discrepancy.repository.port';
import {
  RECONCILIATION_AUDIT_PORT,
  type ReconciliationAuditRepositoryPort,
} from '../../ports/repositories/reconciliation-audit.repository.port';
import {
  UNIVERSITY_TERMINAL_EXPORT_PORT,
  type UniversityTerminalExportPort,
} from '../../ports/clients/university-terminal-export.port';
import {
  PAYMENT_CLIENT_PORT,
  type PaymentClientPort,
} from '../../ports/clients/payment-client.port';
import type { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export const UNIVERSITY_TERMINAL_STREAM = 'university-terminal-export';

export interface ReconcileTerminalsSummary {
  matched: number;
  quarantined: number;
  nextCursor: string | null;
}

@Injectable()
export class ReconcileTerminalsHandler {
  private readonly logger = new Logger(ReconcileTerminalsHandler.name);

  constructor(
    @Inject(SERVICE_CONFIG)
    private readonly config: ReconciliationConfig,
    @Inject(UNIVERSITY_TERMINAL_EXPORT_PORT)
    private readonly university: UniversityTerminalExportPort,
    @Inject(PAYMENT_CLIENT_PORT)
    private readonly paymentClient: PaymentClientPort,
    @Inject(RECONCILIATION_AUDIT_PORT)
    private readonly auditRepo: ReconciliationAuditRepositoryPort,
    @Inject(DISCREPANCY_REPOSITORY_PORT)
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: ReconcileTerminalsCommand): Promise<ReconcileTerminalsSummary> {
    const page = await this.university.read(command.cursor);
    let matched = 0;
    let quarantined = 0;

    for (const item of page.items) {
      if (item.bankId !== this.config.PARTNER_BANK_ID) {
        quarantined++;
        await this.handleQuarantine({
          paymentId: item.paymentId,
          source: 'UNIVERSITY_EXPORT',
          reason: 'BANK_ID_MISMATCH',
          payload: { terminal: item, expectedBankId: this.config.PARTNER_BANK_ID },
          discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
        });
        continue;
      }

      const payment = await this.paymentClient.getPayment(item.paymentId);

      if (!payment) {
        quarantined++;
        await this.handleQuarantine({
          paymentId: item.paymentId,
          source: 'UNIVERSITY_EXPORT',
          reason: 'PAYMENT_RECORD_NOT_FOUND',
          payload: { terminal: item },
          discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
        });
        continue;
      }

      if (item.outcome === 'ACCEPTED') {
        if (payment.status === 'SUCCEEDED') {
          matched++;
        } else if (payment.status === 'FAILED' || payment.status === 'EXPIRED') {
          quarantined++;
          await this.handleQuarantine({
            paymentId: item.paymentId,
            source: 'UNIVERSITY_EXPORT',
            reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_ACCEPTED',
            payload: { paymentStatus: payment.status, terminal: item },
            discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
          });
        } else {
          // In progress (AWAITING_UNIVERSITY or PROCESSING)
          matched++;
        }
      } else {
        // REJECTED or CLOSED
        if (payment.status === 'SUCCEEDED') {
          quarantined++;
          await this.handleQuarantine({
            paymentId: item.paymentId,
            source: 'UNIVERSITY_EXPORT',
            reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_REJECTED',
            payload: { paymentStatus: payment.status, terminal: item },
            discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
          });
        } else {
          matched++;
        }
      }
    }

    const highWatermark = page.nextCursor ?? command.cursor;
    const reconciliationPage = ReconciliationPage.create({
      actor: command.actor,
      inputCursor: command.cursor,
      nextCursor: page.nextCursor,
      matched,
      quarantined,
    });
    await this.auditRepo.record(reconciliationPage);
    if (highWatermark !== null) {
      await this.auditRepo.saveCursor?.(UNIVERSITY_TERMINAL_STREAM, highWatermark);
    }

    this.logger.log(
      `Reconciliation page processed: matched=${matched}, quarantined=${quarantined}, nextCursor=${page.nextCursor}`,
    );

    return {
      matched,
      quarantined,
      nextCursor: page.nextCursor,
    };
  }

  private async handleQuarantine(input: {
    paymentId: string;
    source: string;
    reason: string;
    payload: Record<string, unknown>;
    discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH' | 'AMOUNT_MISMATCH';
  }): Promise<void> {
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          paymentId: input.paymentId.toLowerCase(),
          source: input.source,
          reason: input.reason,
        }),
      )
      .digest('hex');

    await this.auditRepo.recordQuarantine({
      id: uuidv7(),
      paymentId: input.paymentId,
      source: input.source,
      reason: input.reason,
      digest,
      payload: input.payload,
      recordedAt: new Date(),
    });

    const existing = await this.discrepancyRepo.findByPaymentIdAndType(
      input.paymentId,
      input.discrepancyType,
    );
    if (!existing) {
      const discrepancy = Discrepancy.create({
        paymentId: input.paymentId,
        discrepancyType: input.discrepancyType,
        details: { reason: input.reason, ...input.payload },
      });
      await this.discrepancyRepo.save(discrepancy);
    }
  }
}
