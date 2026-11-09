import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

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
 * Infrastructure Adapter for Double-Entry Ledger Posting.
 * Enforces INV-003: Exactly one double-entry debit in ledger per successful payment.
 */
@Injectable()
export class LedgerPostingAdapter {
  async executeCapture(client: PoolClient, params: { paymentId: string; accountId: string; holdAmount: bigint }): Promise<void> {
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

    const targetJournal = randomUUID();
    await client.query(
      "INSERT INTO journals (id, payment_id, operation) VALUES ($1, $2, 'CAPTURE')",
      [targetJournal, params.paymentId],
    );
    await client.query(
      `INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd)
       VALUES ($1, $2, $3), ($1, $4, $5)`,
      [targetJournal, params.accountId, -params.holdAmount, posting.id, params.holdAmount],
    );
  }

  async releaseReservation(client: PoolClient, params: { paymentId: string; accountId: string; amountVnd: string }): Promise<boolean> {
    const released = await client.query(
      'UPDATE accounts SET reserved_vnd = reserved_vnd - $2 WHERE id = $1 AND reserved_vnd >= $2',
      [params.accountId, params.amountVnd],
    );
    if (released.rowCount !== 1) return false;
    await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [params.paymentId]);
    return true;
  }
}
