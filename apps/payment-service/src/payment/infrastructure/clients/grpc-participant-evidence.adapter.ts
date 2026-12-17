import type { AccountClientPort, LedgerClientPort } from '../../application/ports/payment.ports';
import type { ParticipantEvidencePort } from '../../application/ports/participant-evidence.port';
import type { ParticipantEvidence, ParticipantStep } from '../../domain/participant-evidence';

function integer(value: string | number | bigint): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new Error('Unsafe monetary value from participant');
  return BigInt(value);
}

export class GrpcParticipantEvidenceAdapter implements ParticipantEvidencePort {
  constructor(
    private readonly account: Pick<AccountClientPort, 'getReservation'>,
    private readonly ledger: Pick<LedgerClientPort, 'getJournal'>,
  ) {}

  async inquire(paymentId: string, step: ParticipantStep): Promise<ParticipantEvidence | null> {
    try {
      if (step === 'POST_LEDGER') {
        const journal = await this.ledger.getJournal(paymentId);
        return {
          kind: 'JOURNAL',
          paymentId: journal.payment_id,
          journalId: journal.journal_id,
          operation: journal.operation,
          entries: journal.entries.map((entry) => ({
            accountId: entry.account_id,
            amountVnd: integer(entry.signed_amount_vnd),
          })),
        };
      }
      const reservation = await this.account.getReservation(paymentId);
      return {
        kind: 'RESERVATION',
        paymentId: reservation.reservation_id,
        accountId: reservation.account_id ?? null,
        status: reservation.status,
        amountVnd: integer(reservation.amount_vnd),
      };
    } catch (error) {
      // The owner has no authoritative record. Transport failures must retry.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 5) {
        return null;
      }
      throw error;
    }
  }
}
