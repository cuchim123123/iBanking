import { ReleaseResult } from '@ibanking/contracts/grpc';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { evaluateOrphanHold } from '../../../domain/policies/reconciliation.policies';
import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { type AccountClientPort } from '../../ports/clients/account-client.port';
import { type PaymentClientPort } from '../../ports/clients/payment-client.port';
import { type UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import { mapWithConcurrency } from '../../shared/concurrency';
import type { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';

const ORPHAN_AUDIT_CONCURRENCY = 8;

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

    const inspected = await mapWithConcurrency(
      command.paymentIds,
      ORPHAN_AUDIT_CONCURRENCY,
      async (paymentId) => {
        const reservation = await this.accountClient.getReservation(paymentId);
        if (!reservation || reservation.status !== 'ACTIVE') {
          return null;
        }

        const createdAtMs = new Date(reservation.created_at_iso).getTime();
        if (Number.isNaN(createdAtMs)) {
          this.logger.error(
            `Invalid created_at_iso='${reservation.created_at_iso}' on active reservation for payment ${paymentId}; skipping auto-release`,
          );
          return null;
        }

        const ageMs = now - createdAtMs;
        if (ageMs < command.thresholdMinutes * 60 * 1000) {
          return null;
        }

        const [payment, uniResult] = await Promise.all([
          this.paymentClient.getPayment(paymentId),
          this.university.inquire(paymentId).then(
            (status) => ({ ok: true as const, status }),
            (err) => ({ ok: false as const, err }),
          ),
        ]);

        if (!uniResult.ok) {
          this.logger.warn(
            `University inquiry unavailable for payment ${paymentId}: ${(uniResult.err as Error).message}. Retaining hold as UNRESOLVED.`,
          );
          return null;
        }

        return {
          paymentId,
          ageMs,
          reservation,
          payment,
          uniStatus: uniResult.status,
        };
      },
    );

    const candidates = inspected.filter((item): item is NonNullable<typeof item> => item !== null);
    if (candidates.length === 0) {
      return {
        auditedCount: command.paymentIds.length,
        orphanCount: 0,
        releasedCount: 0,
      };
    }

    const openByKey = new Map<string, Discrepancy>();
    if (this.discrepancyRepo.findOpenByPaymentIdsAndTypes) {
      const openList = await this.discrepancyRepo.findOpenByPaymentIdsAndTypes(
        candidates.map((c) => c.paymentId),
        ['UNRESOLVED_SETTLEMENT_MISMATCH', 'ORPHAN_HOLD_ALERT'],
      );
      for (const d of openList) {
        openByKey.set(`${d.paymentId.toLowerCase()}:${d.discrepancyType}`, d);
      }
    }

    const getExisting = async (
      paymentId: string,
      type: 'UNRESOLVED_SETTLEMENT_MISMATCH' | 'ORPHAN_HOLD_ALERT',
    ): Promise<Discrepancy | null> => {
      if (this.discrepancyRepo.findOpenByPaymentIdsAndTypes) {
        return openByKey.get(`${paymentId.toLowerCase()}:${type}`) ?? null;
      }
      return this.discrepancyRepo.findByPaymentIdAndType(paymentId, type);
    };

    const toSave: Discrepancy[] = [];

    for (const { paymentId, ageMs, reservation, payment, uniStatus } of candidates) {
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
        const existing = await getExisting(paymentId, 'UNRESOLVED_SETTLEMENT_MISMATCH');
        if (!existing) {
          const created = Discrepancy.create({
            paymentId,
            discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
            details: evaluation.details,
          });
          openByKey.set(`${paymentId.toLowerCase()}:UNRESOLVED_SETTLEMENT_MISMATCH`, created);
          toSave.push(created);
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

      let discrepancy = await getExisting(paymentId, 'ORPHAN_HOLD_ALERT');
      let dirty = false;
      if (!discrepancy) {
        discrepancy = Discrepancy.create({
          paymentId,
          discrepancyType: 'ORPHAN_HOLD_ALERT',
          details: evaluation.details,
        });
        openByKey.set(`${paymentId.toLowerCase()}:ORPHAN_HOLD_ALERT`, discrepancy);
        dirty = true;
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
            dirty = true;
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

      if (dirty) {
        toSave.push(discrepancy);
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
      orphanCount,
      releasedCount,
    };
  }
}
