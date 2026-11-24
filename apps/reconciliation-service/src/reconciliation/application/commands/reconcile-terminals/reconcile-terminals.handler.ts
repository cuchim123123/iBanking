import { createHash } from 'node:crypto';
import { uuidv7 } from '@ibanking/contracts';
import { type ReconciliationConfig } from '@ibanking/runtime/config';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { ReconciliationPageRecord } from '../../records/reconciliation-page.record';
import { evaluateTerminalSettlementMatch } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import {
  type QuarantineItem,
  type ReconciliationAuditRepositoryPort,
} from '../../ports/repositories/reconciliation-audit.repository.port';
import { type UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { mapWithConcurrency } from '../../shared/concurrency';
import { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export const UNIVERSITY_TERMINAL_STREAM = 'university-terminal-export';
const RECONCILE_RPC_CONCURRENCY = 8;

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

    const payments = await mapWithConcurrency(
      page.items,
      RECONCILE_RPC_CONCURRENCY,
      async (item) =>
        item.bankId === this.config.PARTNER_BANK_ID
          ? this.paymentClient.getPayment(item.paymentId)
          : null,
    );

    const pendingQuarantines: Array<{
      quarantine: QuarantineItem;
      paymentId: string;
      reason: string;
      payload: Record<string, unknown>;
      discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH' | 'AMOUNT_MISMATCH';
    }> = [];

    for (let i = 0; i < page.items.length; i++) {
      const item = page.items[i]!;
      const payment = payments[i] ?? null;

      const evaluation = evaluateTerminalSettlementMatch(
        item,
        this.config.PARTNER_BANK_ID,
        payment,
      );
      if (evaluation.kind === 'MATCHED') {
        matched++;
      } else {
        quarantined++;
        const digest = createHash('sha256')
          .update(
            JSON.stringify({
              paymentId: item.paymentId.toLowerCase(),
              source: 'UNIVERSITY_EXPORT',
              reason: evaluation.reason,
            }),
          )
          .digest('hex');
        pendingQuarantines.push({
          quarantine: {
            id: uuidv7(),
            paymentId: item.paymentId,
            source: 'UNIVERSITY_EXPORT',
            reason: evaluation.reason,
            digest,
            payload: evaluation.payload,
            recordedAt: new Date(),
          },
          paymentId: item.paymentId,
          reason: evaluation.reason,
          payload: evaluation.payload,
          discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
        });
      }
    }

    if (pendingQuarantines.length > 0) {
      await this.flushQuarantines(pendingQuarantines);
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

  private async flushQuarantines(
    items: Array<{
      quarantine: QuarantineItem;
      paymentId: string;
      reason: string;
      payload: Record<string, unknown>;
      discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH' | 'AMOUNT_MISMATCH';
    }>,
  ): Promise<void> {
    if (this.auditRepo.recordQuarantineBatch) {
      await this.auditRepo.recordQuarantineBatch(items.map((item) => item.quarantine));
    } else {
      for (const item of items) {
        await this.auditRepo.recordQuarantine(item.quarantine);
      }
    }

    const openKeys = new Set<string>();
    if (this.discrepancyRepo.findOpenByPaymentIdsAndTypes) {
      const existingList = await this.discrepancyRepo.findOpenByPaymentIdsAndTypes(
        items.map((i) => i.paymentId),
        ['UNRESOLVED_SETTLEMENT_MISMATCH', 'AMOUNT_MISMATCH'],
      );
      for (const existing of existingList) {
        openKeys.add(`${existing.paymentId.toLowerCase()}:${existing.discrepancyType}`);
      }
    } else {
      for (const item of items) {
        const existing = await this.discrepancyRepo.findByPaymentIdAndType(
          item.paymentId,
          item.discrepancyType,
        );
        if (existing) {
          openKeys.add(`${item.paymentId.toLowerCase()}:${item.discrepancyType}`);
        }
      }
    }

    const toSave: Discrepancy[] = [];
    for (const item of items) {
      const key = `${item.paymentId.toLowerCase()}:${item.discrepancyType}`;
      if (openKeys.has(key)) continue;
      openKeys.add(key);
      toSave.push(
        Discrepancy.create({
          paymentId: item.paymentId,
          discrepancyType: item.discrepancyType,
          details: { reason: item.reason, ...item.payload },
        }),
      );
    }

    if (toSave.length === 0) return;
    if (this.discrepancyRepo.saveBatch) {
      await this.discrepancyRepo.saveBatch(toSave);
    } else {
      for (const discrepancy of toSave) {
        await this.discrepancyRepo.save(discrepancy);
      }
    }
  }
}
