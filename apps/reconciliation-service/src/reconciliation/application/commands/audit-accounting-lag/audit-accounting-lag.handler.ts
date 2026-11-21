import { Inject, Injectable, Logger } from '@nestjs/common';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from '../../ports/repositories/discrepancy.repository.port';
import {
  PAYMENT_CLIENT_PORT,
  type PaymentClientPort,
} from '../../ports/clients/payment-client.port';
import { LEDGER_CLIENT_PORT, type LedgerClientPort } from '../../ports/clients/ledger-client.port';
import type { AuditAccountingLagCommand } from './audit-accounting-lag.command';

export interface AccountingLagAuditResult {
  auditedCount: number;
  laggingCount: number;
  healthyCount: number;
}

@Injectable()
export class AuditAccountingLagHandler {
  private readonly logger = new Logger(AuditAccountingLagHandler.name);

  constructor(
    @Inject(PAYMENT_CLIENT_PORT)
    private readonly paymentClient: PaymentClientPort,
    @Inject(LEDGER_CLIENT_PORT)
    private readonly ledgerClient: LedgerClientPort,
    @Inject(DISCREPANCY_REPOSITORY_PORT)
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: AuditAccountingLagCommand): Promise<AccountingLagAuditResult> {
    let laggingCount = 0;
    let healthyCount = 0;
    const now = Date.now();
    const thresholdMs = command.lagThresholdSeconds * 1000;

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

      if (journal) {
        const entries = journal.entries ?? [];
        const sum = entries.reduce((acc, e) => acc + BigInt(e.signed_amount_vnd), 0n);
        const debitEntry = entries.find((e) => BigInt(e.signed_amount_vnd) < 0n);
        const journalAmount = debitEntry ? -BigInt(debitEntry.signed_amount_vnd) : null;
        const expectedAmount = BigInt(payment.amount_vnd);

        const isCorruptOrMismatched =
          entries.length < 2 ||
          sum !== 0n ||
          journalAmount === null ||
          journalAmount !== expectedAmount;

        if (isCorruptOrMismatched) {
          this.logger.error(
            `Critical mismatch: journal entries=${entries.length}, sum=${sum}, amount=${journalAmount ?? 'NONE'} !== payment amount ${payment.amount_vnd}`,
          );
          let amountDiscrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
            paymentId,
            'AMOUNT_MISMATCH',
          );
          if (!amountDiscrepancy) {
            amountDiscrepancy = Discrepancy.create({
              paymentId,
              discrepancyType: 'AMOUNT_MISMATCH',
              details: {
                entryCount: entries.length,
                balanceSumVnd: sum.toString(),
                journalAmountVnd: journalAmount?.toString() ?? 'NONE',
                paymentAmountVnd: payment.amount_vnd,
              },
            });
            await this.discrepancyRepo.save(amountDiscrepancy);
          }
        } else {
          healthyCount++;
          if (existingDiscrepancy && !existingDiscrepancy.resolved) {
            existingDiscrepancy.resolve();
            await this.discrepancyRepo.save(existingDiscrepancy);
            this.logger.log(`Resolved ACCOUNTING_LAG_ALERT for payment ${paymentId}`);
          }
        }
      } else {
        const completedAtMs = payment.completed_at_iso
          ? new Date(payment.completed_at_iso).getTime()
          : new Date(payment.created_at_iso).getTime();
        const elapsedMs = now - completedAtMs;

        if (elapsedMs >= thresholdMs) {
          laggingCount++;
          if (!existingDiscrepancy) {
            const discrepancy = Discrepancy.create({
              paymentId,
              discrepancyType: 'ACCOUNTING_LAG_ALERT',
              details: {
                elapsedSeconds: Math.floor(elapsedMs / 1000),
                thresholdSeconds: command.lagThresholdSeconds,
                status: payment.status,
                completedAt: payment.completed_at_iso,
              },
            });
            await this.discrepancyRepo.save(discrepancy);
            this.logger.warn(
              `Detected ACCOUNTING_LAG_ALERT for payment ${paymentId}: lag=${Math.floor(elapsedMs / 1000)}s`,
            );
          }
        } else {
          healthyCount++;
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
