import type { AccountClientPort } from '../../ports/clients/account-client.port';
import type { LedgerClientPort } from '../../ports/clients/ledger-client.port';
import type { PaymentRecoveryPort } from '../../ports/clients/payment-recovery.port';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import {
  evaluateTerminalSettlementMatch,
  terminalEffectsAgree,
} from '../../../domain/policies/reconciliation.policies';
import { ReconciliationPageRecord } from '../../records/reconciliation-page.record';
import type { QuarantineItem } from '../../ports/repositories/reconciliation-audit.repository.port';
import type { TerminalScanPort } from '../../ports/repositories/terminal-scan.port';
import type { UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import { mapWithConcurrency } from '../../shared/concurrency';
import type { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export function universityTerminalStream(bankId: string): string {
  return 'university-terminal-export:v2:' + bankId;
}

const RECONCILE_RPC_CONCURRENCY = 8;

export interface ReconcileTerminalsSummary {
  readonly matched: number;
  readonly quarantined: number;
  readonly nextCursor: string | null;
}

export class ReconcileTerminalsHandler {
  constructor(
    private readonly bankId: string,
    private readonly university: UniversityTerminalExportPort,
    private readonly payments: PaymentClientPort,
    private readonly recovery: PaymentRecoveryPort,
    private readonly effects: { account: AccountClientPort; ledger: LedgerClientPort },
    private readonly scan: TerminalScanPort,
    private readonly newId: () => string,
    private readonly digest: (paymentId: string, reason: string) => string,
    private readonly now: () => Date,
  ) {}

  async execute(command: ReconcileTerminalsCommand): Promise<ReconcileTerminalsSummary> {
    const stream = universityTerminalStream(this.bankId);
    const cursor = command.scheduled ? await this.scan.getCursor(stream) : command.cursor;
    const exportPage = await this.university.read(cursor);
    if (command.scheduled && exportPage.items.length === 0 && exportPage.resumeCursor === cursor) {
      return { matched: 0, quarantined: 0, nextCursor: exportPage.nextCursor };
    }

    const evaluations = await mapWithConcurrency(
      exportPage.items,
      RECONCILE_RPC_CONCURRENCY,
      async (item) => {
        const payment =
          item.bankId === this.bankId ? await this.payments.getPayment(item.paymentId) : null;
        const evaluation = evaluateTerminalSettlementMatch(item, this.bankId, payment);
        if (evaluation.kind !== 'MATCHED') return { item, evaluation };
        const result = command.scheduled
          ? await this.recovery.recover(item.paymentId, { kind: 'EXPORT', evidence: item })
          : null;
        if (result === 'BUSY' || result === 'NOT_TERMINAL')
          throw new Error('Payment recovery must be retried');
        if (result === 'CONFLICT') {
          return {
            item,
            evaluation: {
              kind: 'QUARANTINE' as const,
              reason: 'PAYMENT_OWNER_EVIDENCE_CONFLICT',
              payload: { terminal: item },
            },
          };
        }
        if (payment && (payment.status === 'SUCCEEDED' || payment.status === 'FAILED')) {
          const [hold, journal] = await Promise.all([
            this.effects.account.getReservation(item.paymentId),
            this.effects.ledger.getJournal(item.paymentId),
          ]);
          if (!terminalEffectsAgree(payment, payment.status === 'SUCCEEDED', hold, journal)) {
            return {
              item,
              evaluation: {
                kind: 'QUARANTINE' as const,
                reason: 'FINANCIAL_OWNER_EFFECT_MISMATCH',
                payload: { terminal: item },
              },
            };
          }
        }
        return { item, evaluation };
      },
    );
    const quarantines: QuarantineItem[] = [];
    const discrepancies: Discrepancy[] = [];
    const recordedAt = this.now();
    for (const { item, evaluation } of evaluations) {
      if (evaluation.kind === 'MATCHED') continue;
      quarantines.push({
        id: this.newId(),
        paymentId: item.paymentId,
        source: 'UNIVERSITY_EXPORT',
        reason: evaluation.reason,
        digest: this.digest(item.paymentId, evaluation.reason),
        payload: evaluation.payload,
        recordedAt,
      });
      discrepancies.push(
        Discrepancy.create({
          paymentId: item.paymentId,
          discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
          details: { reason: evaluation.reason, ...evaluation.payload },
        }),
      );
    }

    const summary = {
      matched: exportPage.items.length - quarantines.length,
      quarantined: quarantines.length,
      nextCursor: exportPage.nextCursor,
    };
    const page = ReconciliationPageRecord.create({
      id: this.newId(),
      recordedAt,
      actor: command.actor,
      inputCursor: cursor,
      ...summary,
    });
    const committed = await this.scan.commitPage({
      page,
      quarantines,
      discrepancies,
      checkpoint: command.scheduled
        ? { stream, expected: cursor, resume: exportPage.resumeCursor }
        : undefined,
    });
    return committed ? summary : { matched: 0, quarantined: 0, nextCursor: null };
  }
}
