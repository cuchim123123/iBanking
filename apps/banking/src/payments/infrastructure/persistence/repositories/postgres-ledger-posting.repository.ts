import type { PoolClient } from 'pg';
import { uuidv7 } from '@ibanking/contracts';

export interface CaptureLedgerParams {
  readonly paymentId: string;
  readonly accountId: string;
  readonly holdAmount: bigint;
}

export interface ReleaseReservationParams {
  readonly paymentId: string;
  readonly accountId: string;
  readonly amountVnd: string;
}

/**
 * PostgreSQL ledger posting repository for atomic double-entry capture and hold release.
 * Enforces INV-003: Exactly one double-entry debit in ledger per successful payment.
 */
export class PostgresLedgerPostingRepository {
  async executeCapture(client: PoolClient, params: CaptureLedgerParams): Promise<string> {
    const {
      rows: [posting],
    } = await client.query<{ id: string }>(
      "SELECT id FROM accounts WHERE role = 'TUITION_POSTING'",
    );
    if (!posting) throw new Error('TUITION_POSTING account missing');

    const updated = await client.query(
      "UPDATE accounts SET posted_balance_vnd = posted_balance_vnd - $2, reserved_vnd = reserved_vnd - $2 WHERE id = $1 AND role = 'PAYER' AND reserved_vnd >= $2",
      [params.accountId, params.holdAmount],
    );
    if (updated.rowCount !== 1) throw new Error('Capture has no covered hold');

    const targetJournal = uuidv7();
    await client.query(
      "INSERT INTO journals (id, payment_id, operation) VALUES ($1, $2, 'CAPTURE')",
      [targetJournal, params.paymentId],
    );
    await client.query(
      `INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd)
       VALUES ($1, $2, $3), ($1, $4, $5)`,
      [targetJournal, params.accountId, -params.holdAmount, posting.id, params.holdAmount],
    );
    return targetJournal;
  }

  async releaseReservation(client: PoolClient, params: ReleaseReservationParams): Promise<boolean> {
    const released = await client.query(
      'UPDATE accounts SET reserved_vnd = reserved_vnd - $2 WHERE id = $1 AND reserved_vnd >= $2',
      [params.accountId, params.amountVnd],
    );
    if (released.rowCount !== 1) return false;
    await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [params.paymentId]);
    return true;
  }
}
