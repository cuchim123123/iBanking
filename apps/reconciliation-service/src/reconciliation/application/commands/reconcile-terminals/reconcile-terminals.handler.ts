import { createHash } from 'node:crypto';
import { uuidv7 } from '@ibanking/contracts';
import { type ReconciliationConfig } from '@ibanking/runtime/config';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { ReconciliationPageRecord } from '../../records/reconciliation-page.record';
import { evaluateTerminalSettlementMatch } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { type ReconciliationAuditRepositoryPort } from '../../ports/repositories/reconciliation-audit.repository.port';
import { type UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export const UNIVERSITY_TERMINAL_STREAM = 'university-terminal-export';

export interface ReconcileTerminalsSummary {
  matched: number;
  quarantined: number;
  nextCursor: string | null;
}

export class ReconcileTerminalsHandler {
  private readonly logger = {
    log: (msg: string) => console.info(`[ReconcileTerminalsHandler] ${msg}`),
    warn: (msg: string) => console.warn(`[ReconcileTerminalsHandler] ${msg}`),
    error: (msg: string) => console.error(`[ReconcileTerminalsHandler] ${msg}`),
  };

  constructor(
    private readonly config: ReconciliationConfig,
    private readonly university: UniversityTerminalExportPort,
    private readonly paymentClient: PaymentClientPort,
    private readonly auditRepo: ReconciliationAuditRepositoryPort,
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async runScheduledCycle(
    actor: string,
    fallbackCursor: string | null = null,
  ): Promise<ReconcileTerminalsSummary> {
    const persistedCursor = await this.auditRepo.getCursor?.(UNIVERSITY_TERMINAL_STREAM);
    let cursor = persistedCursor ?? fallbackCursor;
    if (cursor === null) {
      const lastPage = await this.auditRepo.getLastPage();
      cursor = lastPage?.nextCursor ?? lastPage?.inputCursor ?? null;
    }
    return this.execute(new ReconcileTerminalsCommand(actor, cursor));
  }

  async execute(command: ReconcileTerminalsCommand): Promise<ReconcileTerminalsSummary> {
    const page = await this.university.read(command.cursor);
    let matched = 0;
    let quarantined = 0;

    for (const item of page.items) {
      const payment =
        item.bankId === this.config.PARTNER_BANK_ID
          ? await this.paymentClient.getPayment(item.paymentId)
          : null;

      const evaluation = evaluateTerminalSettlementMatch(
        item,
        this.config.PARTNER_BANK_ID,
        payment,
      );
      if (evaluation.kind === 'MATCHED') {
        matched++;
      } else {
        quarantined++;
        await this.handleQuarantine({
          paymentId: item.paymentId,
          source: 'UNIVERSITY_EXPORT',
          reason: evaluation.reason,
          payload: evaluation.payload,
          discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
        });
      }
    }

    const highWatermark = page.nextCursor ?? command.cursor;
    const reconciliationPage = ReconciliationPageRecord.create({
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
