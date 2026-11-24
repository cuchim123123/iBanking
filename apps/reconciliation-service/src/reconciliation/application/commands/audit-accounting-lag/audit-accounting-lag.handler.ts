import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { evaluateAccountingLag } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { type LedgerClientPort } from '../../ports/clients/ledger-client.port';
import { mapWithConcurrency } from '../../shared/concurrency';
import type { AuditAccountingLagCommand } from './audit-accounting-lag.command';

const AUDIT_RPC_CONCURRENCY = 8;

export interface AccountingLagAuditResult {
  auditedCount: number;
  laggingCount: number;
  healthyCount: number;
}

export class AuditAccountingLagHandler {
  private readonly logger = {
    log: (msg: string) => console.info(`[AuditAccountingLagHandler] ${msg}`),
    warn: (msg: string) => console.warn(`[AuditAccountingLagHandler] ${msg}`),
    error: (msg: string) => console.error(`[AuditAccountingLagHandler] ${msg}`),
  };

  constructor(
    private readonly paymentClient: PaymentClientPort,
    private readonly ledgerClient: LedgerClientPort,
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: AuditAccountingLagCommand): Promise<AccountingLagAuditResult> {
    let laggingCount = 0;
    let healthyCount = 0;
    const now = Date.now();

    const fetched = await mapWithConcurrency(
      command.paymentIds,
      AUDIT_RPC_CONCURRENCY,
      async (paymentId) => {
        const payment = await this.paymentClient.getPayment(paymentId);
        if (!payment || payment.status !== 'SUCCEEDED') {
          return null;
        }
        const journal = await this.ledgerClient.getJournal(paymentId);
        return { paymentId, payment, journal };
      },
    );

    const succeededItems = fetched.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    );
    if (succeededItems.length === 0) {
      return {
        auditedCount: command.paymentIds.length,
        laggingCount: 0,
        healthyCount: 0,
      };
    }

    const openByKey = new Map<string, Discrepancy>();
    if (this.discrepancyRepo.findOpenByPaymentIdsAndTypes) {
      const openList = await this.discrepancyRepo.findOpenByPaymentIdsAndTypes(
        succeededItems.map((i) => i.paymentId),
        ['ACCOUNTING_LAG_ALERT', 'AMOUNT_MISMATCH'],
      );
      for (const d of openList) {
        openByKey.set(`${d.paymentId.toLowerCase()}:${d.discrepancyType}`, d);
      }
    }

    const getExisting = async (
      paymentId: string,
      type: 'ACCOUNTING_LAG_ALERT' | 'AMOUNT_MISMATCH',
    ): Promise<Discrepancy | null> => {
      if (this.discrepancyRepo.findOpenByPaymentIdsAndTypes) {
        return openByKey.get(`${paymentId.toLowerCase()}:${type}`) ?? null;
      }
      return this.discrepancyRepo.findByPaymentIdAndType(paymentId, type);
    };

    const toSave: Discrepancy[] = [];

    for (const { paymentId, payment, journal } of succeededItems) {
      const evaluation = evaluateAccountingLag(payment, journal, now, command.lagThresholdSeconds);
      if (evaluation.kind === 'SKIP') {
        continue;
      }
      if (evaluation.kind === 'WITHIN_THRESHOLD') {
        healthyCount++;
        continue;
      }

      const existingLag = await getExisting(paymentId, 'ACCOUNTING_LAG_ALERT');

      switch (evaluation.kind) {
        case 'HEALTHY':
          healthyCount++;
          if (existingLag?.resolveIfOpen()) {
            toSave.push(existingLag);
            this.logger.log(`Resolved ACCOUNTING_LAG_ALERT for payment ${paymentId}`);
          }
          break;
        case 'AMOUNT_MISMATCH': {
          this.logger.error(
            `Critical mismatch: journal entries=${String(evaluation.details.entryCount)}, sum=${String(evaluation.details.balanceSumVnd)}, amount=${String(evaluation.details.journalAmountVnd)} !== payment amount ${payment.amount_vnd}`,
          );
          if (existingLag?.resolveIfOpen()) {
            toSave.push(existingLag);
          }
          const amountDiscrepancy = await getExisting(paymentId, 'AMOUNT_MISMATCH');
          if (!amountDiscrepancy) {
            const created = Discrepancy.create({
              paymentId,
              discrepancyType: 'AMOUNT_MISMATCH',
              details: evaluation.details,
            });
            openByKey.set(`${paymentId.toLowerCase()}:AMOUNT_MISMATCH`, created);
            toSave.push(created);
          }
          break;
        }
        case 'LAG_ALERT': {
          laggingCount++;
          if (!existingLag) {
            const created = Discrepancy.create({
              paymentId,
              discrepancyType: 'ACCOUNTING_LAG_ALERT',
              details: evaluation.details,
            });
            openByKey.set(`${paymentId.toLowerCase()}:ACCOUNTING_LAG_ALERT`, created);
            toSave.push(created);
            this.logger.warn(
              `Detected ACCOUNTING_LAG_ALERT for payment ${paymentId}: lag=${evaluation.elapsedSeconds}s`,
            );
          }
          break;
        }
      }
    }

    if (toSave.length > 0) {
      if (this.discrepancyRepo.saveBatch) {
        await this.discrepancyRepo.saveBatch(toSave);
      } else {
        for (const discrepancy of toSave) {
          await this.discrepancyRepo.save(discrepancy);
        }
      }
    }

    return {
      auditedCount: command.paymentIds.length,
      laggingCount,
      healthyCount,
    };
  }
}
