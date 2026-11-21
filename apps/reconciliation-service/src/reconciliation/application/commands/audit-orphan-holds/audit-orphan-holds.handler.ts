import { Inject, Injectable, Logger } from '@nestjs/common';
import { ReleaseResult } from '@ibanking/contracts/grpc';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from '../../ports/repositories/discrepancy.repository.port';
import {
  ACCOUNT_CLIENT_PORT,
  type AccountClientPort,
} from '../../ports/clients/account-client.port';
import {
  PAYMENT_CLIENT_PORT,
  type PaymentClientPort,
} from '../../ports/clients/payment-client.port';
import {
  UNIVERSITY_TERMINAL_EXPORT_PORT,
  type UniversityTerminalExportPort,
} from '../../ports/clients/university-terminal-export.port';
import type { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';

export interface OrphanHoldAuditResult {
  auditedCount: number;
  orphanCount: number;
  releasedCount: number;
}

@Injectable()
export class AuditOrphanHoldsHandler {
  private readonly logger = new Logger(AuditOrphanHoldsHandler.name);

  constructor(
    @Inject(ACCOUNT_CLIENT_PORT)
    private readonly accountClient: AccountClientPort,
    @Inject(PAYMENT_CLIENT_PORT)
    private readonly paymentClient: PaymentClientPort,
    @Inject(UNIVERSITY_TERMINAL_EXPORT_PORT)
    private readonly university: UniversityTerminalExportPort,
    @Inject(DISCREPANCY_REPOSITORY_PORT)
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: AuditOrphanHoldsCommand): Promise<OrphanHoldAuditResult> {
    let orphanCount = 0;
    let releasedCount = 0;
    const now = Date.now();
    const thresholdMs = command.thresholdMinutes * 60 * 1000;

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

      if (ageMs < thresholdMs) {
        continue;
      }

      // Check payment status in payment-service
      const payment = await this.paymentClient.getPayment(paymentId);

      // Verify status with authoritative University integration
      let uniStatus;
      try {
        uniStatus = await this.university.inquire(paymentId);
      } catch (err) {
        this.logger.warn(
          `University inquiry unavailable for payment ${paymentId}: ${(err as Error).message}. Retaining hold as UNRESOLVED.`,
        );
        continue; // In unresolved state, hold MUST be retained per INV-001 and ADR-0006!
      }

      let isProvenOrphan = false;

      if (uniStatus) {
        if (uniStatus.outcome === 'ACCEPTED') {
          // University confirmed acceptance! This is NEVER an orphan hold. It's a missing capture!
          this.logger.error(
            `Critical discrepancy: Payment ${paymentId} has active hold but University is ACCEPTED!`,
          );
          let discrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
            paymentId,
            'UNRESOLVED_SETTLEMENT_MISMATCH',
          );
          if (!discrepancy) {
            discrepancy = Discrepancy.create({
              paymentId,
              discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
              details: {
                reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_ACCEPTED',
                universityOutcome: uniStatus.outcome,
                amountVnd: reservation.amount_vnd,
              },
            });
            await this.discrepancyRepo.save(discrepancy);
          }
          continue; // DO NOT RELEASE!
        }

        if (uniStatus.outcome === 'QUEUED') {
          // Still in flight or undecided at University. Acceptance is still possible!
          this.logger.warn(
            `Payment ${paymentId} is QUEUED at University. Cannot release hold while outcome is undecided.`,
          );
          continue; // DO NOT RELEASE!
        }

        if (uniStatus.outcome === 'REJECTED' || uniStatus.outcome === 'CLOSED') {
          // University terminal non-acceptance proven!
          isProvenOrphan = true;
        }
      } else {
        // University returned 404 (operation never admitted to University)
        // If payment in payment-service failed pre-dispatch (e.g. OTP failure, tuition mismatch),
        // then acceptance is proven impossible.
        const isPreDispatchFailure =
          payment && (payment.status === 'FAILED' || payment.status === 'EXPIRED');

        if (isPreDispatchFailure) {
          isProvenOrphan = true;
        } else {
          this.logger.warn(
            `Payment ${paymentId} not found at University (404) but payment status is ${payment?.status ?? 'NOT_FOUND'}. Retaining hold for audit.`,
          );
          continue;
        }
      }

      if (isProvenOrphan) {
        orphanCount++;
        this.logger.warn(
          `Detected ORPHAN_HOLD_ALERT for payment ${paymentId}: age=${Math.floor(ageMs / 60000)}m, paymentStatus=${payment?.status ?? 'NOT_FOUND'}`,
        );

        let discrepancy = await this.discrepancyRepo.findByPaymentIdAndType(
          paymentId,
          'ORPHAN_HOLD_ALERT',
        );
        if (!discrepancy) {
          discrepancy = Discrepancy.create({
            paymentId,
            discrepancyType: 'ORPHAN_HOLD_ALERT',
            details: {
              ageMinutes: Math.floor(ageMs / 60000),
              thresholdMinutes: command.thresholdMinutes,
              amountVnd: reservation.amount_vnd,
              paymentStatus: payment?.status ?? 'NOT_FOUND',
              universityOutcome: uniStatus?.outcome ?? 'NOT_FOUND_404',
            },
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
              discrepancy.resolve();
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
    }

    return {
      auditedCount: command.paymentIds.length,
      orphanCount,
      releasedCount,
    };
  }
}
