import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { evaluateAccountingLag } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { type LedgerClientPort } from '../../ports/clients/ledger-client.port';
import type { AuditAccountingLagCommand } from './audit-accounting-lag.command';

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

    for (const paymentId of command.paymentIds) {
      const payment = await this.paymentClient.getPayment(paymentId);
      if (!payment || payment.status !== 'SUCCEEDED') {
        continue;
      }

      const journal = await this.ledgerClient.getJournal(paymentId);
      const existingDiscrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
        paymentId,
        'ACCOUNTING_LAG_ALERT',
      );

      const evaluation = evaluateAccountingLag(payment, journal, now, command.lagThresholdSeconds);

      switch (evaluation.kind) {
        case 'SKIP':
          break;
        case 'WITHIN_THRESHOLD':
          healthyCount++;
          break;
        case 'HEALTHY':
          healthyCount++;
          if (existingDiscrepancy?.resolveIfOpen()) {
            await this.discrepancyRepo.save(existingDiscrepancy);
            this.logger.log(`Resolved ACCOUNTING_LAG_ALERT for payment ${paymentId}`);
          }
          break;
        case 'AMOUNT_MISMATCH': {
          this.logger.error(
            `Critical mismatch: journal entries=${String(evaluation.details.entryCount)}, sum=${String(evaluation.details.balanceSumVnd)}, amount=${String(evaluation.details.journalAmountVnd)} !== payment amount ${payment.amount_vnd}`,
          );
          if (existingDiscrepancy?.resolveIfOpen()) {
            await this.discrepancyRepo.save(existingDiscrepancy);
          }
          const amountDiscrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
            paymentId,
            'AMOUNT_MISMATCH',
          );
          if (!amountDiscrepancy) {
            await this.discrepancyRepo.save(
              Discrepancy.create({
                paymentId,
                discrepancyType: 'AMOUNT_MISMATCH',
                details: evaluation.details,
              }),
            );
          }
          break;
        }
        case 'LAG_ALERT': {
          laggingCount++;
          if (!existingDiscrepancy) {
            await this.discrepancyRepo.save(
              Discrepancy.create({
                paymentId,
                discrepancyType: 'ACCOUNTING_LAG_ALERT',
                details: evaluation.details,
              }),
            );
            this.logger.warn(
              `Detected ACCOUNTING_LAG_ALERT for payment ${paymentId}: lag=${evaluation.elapsedSeconds}s`,
            );
          }
          break;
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
