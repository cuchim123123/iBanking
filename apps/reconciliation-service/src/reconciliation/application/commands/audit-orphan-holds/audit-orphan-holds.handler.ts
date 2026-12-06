import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import { agedHoldMs, evaluateOrphanHold } from '../../../domain/policies/reconciliation.policies';
import type { DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import type { AccountClientPort } from '../../ports/clients/account-client.port';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import type { UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import { mapWithConcurrency } from '../../shared/concurrency';
import type { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';

const ORPHAN_AUDIT_CONCURRENCY = 8;

export interface OrphanHoldAuditResult {
  auditedCount: number;
  orphanCount: number;
  releasedCount: 0;
}

export class AuditOrphanHoldsHandler {
  constructor(
    private readonly accountClient: AccountClientPort,
    private readonly paymentClient: PaymentClientPort,
    private readonly university: Pick<UniversityTerminalExportPort, 'inquire'>,
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: AuditOrphanHoldsCommand): Promise<OrphanHoldAuditResult> {
    const paymentIds = [...new Set(command.paymentIds.map((id) => id.toLowerCase()))];
    const now = Date.now();
    const observed = await mapWithConcurrency(
      paymentIds,
      ORPHAN_AUDIT_CONCURRENCY,
      async (paymentId) => {
        const reservation = await this.accountClient.getReservation(paymentId);
        if (!reservation || reservation.status !== 'ACTIVE') return null;
        const ageMs = agedHoldMs(reservation.createdAt, now, command.thresholdMinutes);
        if (ageMs === null) return null;

        const [payment, universityOutcome] = await Promise.all([
          this.paymentClient.getPayment(paymentId),
          this.university.inquire(paymentId).then(
            (operation) => operation?.outcome ?? null,
            (error: unknown) => {
              console.warn(`University inquiry unavailable for payment ${paymentId}`, error);
              return 'UNAVAILABLE' as const;
            },
          ),
        ]);

        const alert = evaluateOrphanHold({
          ageMs,
          thresholdMinutes: command.thresholdMinutes,
          amountVnd: reservation.amountVnd,
          paymentStatus: payment?.status ?? null,
          universityOutcome,
        });
        return alert ? { paymentId, alert } : null;
      },
    );

    const candidates = observed.filter((item) => item !== null);
    if (candidates.length) {
      await this.recordDiscrepancies(candidates);
    }
    return {
      auditedCount: paymentIds.length,
      orphanCount: candidates.filter(({ alert }) => alert.type === 'ORPHAN_HOLD_ALERT').length,
      releasedCount: 0,
    };
  }

  private async recordDiscrepancies(
    candidates: readonly {
      paymentId: string;
      alert: NonNullable<ReturnType<typeof evaluateOrphanHold>>;
    }[],
  ): Promise<void> {
    const batchRead = this.discrepancyRepo.findOpenByPaymentIdsAndTypes?.(
      candidates.map(({ paymentId }) => paymentId),
      ['UNRESOLVED_SETTLEMENT_MISMATCH', 'ORPHAN_HOLD_ALERT'],
    );
    const open = batchRead ? await batchRead : null;
    const openKeys = new Set(open?.map((d) => `${d.paymentId.toLowerCase()}:${d.discrepancyType}`));
    const newDiscrepancies: Discrepancy[] = [];
    for (const { paymentId, alert } of candidates) {
      const alreadyOpen = open
        ? openKeys.has(`${paymentId}:${alert.type}`)
        : Boolean(await this.discrepancyRepo.findByPaymentIdAndType(paymentId, alert.type));
      if (alreadyOpen) continue;
      newDiscrepancies.push(
        Discrepancy.create({
          paymentId,
          discrepancyType: alert.type,
          details: alert.details,
        }),
      );
    }
    if (newDiscrepancies.length === 0) return;
    if (this.discrepancyRepo.saveBatch) {
      await this.discrepancyRepo.saveBatch(newDiscrepancies);
    } else {
      for (const discrepancy of newDiscrepancies) {
        await this.discrepancyRepo.save(discrepancy);
      }
    }
  }
}
