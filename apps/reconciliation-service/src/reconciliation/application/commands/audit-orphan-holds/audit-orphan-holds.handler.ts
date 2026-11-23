import { ReleaseResult } from '@ibanking/contracts/grpc';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { evaluateOrphanHold } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { type AccountClientPort } from '../../ports/clients/account-client.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { type UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import type { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';

export interface OrphanHoldAuditResult {
  auditedCount: number;
  orphanCount: number;
  releasedCount: number;
}

export class AuditOrphanHoldsHandler {
  private readonly logger = {
    log: (msg: string) => console.info(`[AuditOrphanHoldsHandler] ${msg}`),
    warn: (msg: string) => console.warn(`[AuditOrphanHoldsHandler] ${msg}`),
    error: (msg: string) => console.error(`[AuditOrphanHoldsHandler] ${msg}`),
  };

  constructor(
    private readonly accountClient: AccountClientPort,
    private readonly paymentClient: PaymentClientPort,
    private readonly university: UniversityTerminalExportPort,
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: AuditOrphanHoldsCommand): Promise<OrphanHoldAuditResult> {
    let orphanCount = 0;
    let releasedCount = 0;
    const now = Date.now();

    for (const paymentId of command.paymentIds) {
      const reservation = await this.accountClient.getReservation(paymentId);
      if (!reservation || reservation.status !== 'ACTIVE') {
        continue;
      }

      const createdAtMs = new Date(reservation.created_at_iso).getTime();
      if (Number.isNaN(createdAtMs)) {
        this.logger.error(
          `Invalid created_at_iso='${reservation.created_at_iso}' on active reservation for payment ${paymentId}; skipping auto-release`,
        );
        continue;
      }

      const ageMs = now - createdAtMs;
      if (ageMs < command.thresholdMinutes * 60 * 1000) {
        continue;
      }

      const payment = await this.paymentClient.getPayment(paymentId);

      let uniStatus;
      try {
        uniStatus = await this.university.inquire(paymentId);
      } catch (err) {
        this.logger.warn(
          `University inquiry unavailable for payment ${paymentId}: ${(err as Error).message}. Retaining hold as UNRESOLVED.`,
        );
        continue;
      }

      const evaluation = evaluateOrphanHold({
        ageMs,
        thresholdMinutes: command.thresholdMinutes,
        amountVnd: reservation.amount_vnd,
        paymentStatus: payment?.status ?? null,
        uniOutcome: uniStatus?.outcome ?? null,
      });

      if (evaluation.kind === 'ACCEPTED_CONFLICT') {
        this.logger.error(
          `Critical discrepancy: Payment ${paymentId} has active hold but University is ACCEPTED!`,
        );
        const existing = await this.discrepancyRepo.findByPaymentIdAndType(
          paymentId,
          'UNRESOLVED_SETTLEMENT_MISMATCH',
        );
        if (!existing) {
          await this.discrepancyRepo.save(
            Discrepancy.create({
              paymentId,
              discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
              details: evaluation.details,
            }),
          );
        }
        continue;
      }

      if (evaluation.kind === 'QUEUED_RETAIN') {
        this.logger.warn(
          `Payment ${paymentId} is QUEUED at University. Cannot release hold while outcome is undecided.`,
        );
        continue;
      }

      if (evaluation.kind === 'UNRESOLVED_RETAIN') {
        this.logger.warn(
          `Payment ${paymentId} not found at University (404) but payment status is ${evaluation.paymentStatus}. Retaining hold for audit.`,
        );
        continue;
      }

      if (evaluation.kind !== 'PROVEN_ORPHAN') {
        continue;
      }

      orphanCount++;
      this.logger.warn(
        `Detected ORPHAN_HOLD_ALERT for payment ${paymentId}: age=${evaluation.ageMinutes}m, paymentStatus=${payment?.status ?? 'NOT_FOUND'}`,
      );

      let discrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
        paymentId,
        'ORPHAN_HOLD_ALERT',
      );
      if (!discrepancy) {
        discrepancy = Discrepancy.create({
          paymentId,
          discrepancyType: 'ORPHAN_HOLD_ALERT',
          details: evaluation.details,
        });
        await this.discrepancyRepo.save(discrepancy);
      }

      if (command.autoRelease) {
        try {
          const releaseRes = await this.accountClient.releaseReservation(
            paymentId,
            'ORPHAN_HOLD_CLEANUP',
          );
          if (
            releaseRes === ReleaseResult.SUCCESS ||
            releaseRes === ReleaseResult.ALREADY_RELEASED
          ) {
            releasedCount++;
            discrepancy.resolveIfOpen();
            await this.discrepancyRepo.save(discrepancy);
            this.logger.log(`Automatically released orphan hold for payment ${paymentId}`);
          } else {
            this.logger.error(
              `Failed to auto-release orphan hold for payment ${paymentId}: account-service returned ReleaseResult=${String(releaseRes)}`,
            );
          }
        } catch (err) {
          this.logger.error(
            `Failed to auto-release orphan hold for payment ${paymentId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    return {
      auditedCount: command.paymentIds.length,
      orphanCount,
      releasedCount,
    };
  }
}
