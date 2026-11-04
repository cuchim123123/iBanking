import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Callback, Submission, TerminalResult } from '../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import { submissionFingerprint } from '../../../../../packages/runtime/partner-identity';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { Dispatch, HoldRequest, SettlementPort } from '../application/ports/settlement.ports';

type Payment = HoldRequest & { status: string; accountId: string; fingerprint: string | null; dispatchPermitted: boolean };

@Injectable()
export class SettlementStore implements SettlementPort {
  constructor(private readonly db: Postgres, @Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async awaitingHold(paymentId: string): Promise<HoldRequest | null> {
    const [payment] = await this.db.read<HoldRequest>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId", amount_vnd::text AS "amountVnd",
       obligation_version AS version FROM payments WHERE id = $1 AND status = 'PROCESSING'`, [paymentId],
    );
    return payment ?? null;
  }

  async failBeforeHold(paymentId: string, code: string): Promise<void> {
    await this.db.read("UPDATE payments SET status = 'FAILED', failure_code = $2, completed_at = clock_timestamp() WHERE id = $1 AND status = 'PROCESSING'",
      [paymentId, code]);
  }

  async reserve(paymentId: string): Promise<void> {
    await this.db.transaction(async client => {
      const payment = await this.lockPayment(client, paymentId);
      if (!payment || payment.status !== 'PROCESSING') return;
      const guard = await client.query(
        'INSERT INTO obligation_guards (obligation_id, payment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [payment.obligationId, paymentId],
      );
      if (guard.rowCount !== 1) {
        await this.fail(client, paymentId, 'OBLIGATION_IN_PROGRESS');
        return;
      }
      const reserved = await client.query(
        `UPDATE accounts SET reserved_vnd = reserved_vnd + $2
         WHERE id = $1 AND role = 'PAYER' AND posted_balance_vnd - reserved_vnd >= $2`,
        [payment.accountId, payment.amountVnd],
      );
      if (reserved.rowCount !== 1) {
        await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [paymentId]);
        await this.fail(client, paymentId, 'INSUFFICIENT_FUNDS');
        return;
      }
      const { rows: [{ deadline }] } = await client.query<{ deadline: Date }>(
        "SELECT clock_timestamp() + $1 * interval '1 second' AS deadline", [this.config.UNIVERSITY_WINDOW_SECONDS],
      );
      const body: Submission = {
        obligationId: payment.obligationId, expectedVersion: payment.version,
        amountVnd: payment.amountVnd, currency: 'VND', acceptUntil: deadline.toISOString(),
      };
      await client.query("INSERT INTO holds (payment_id, amount_vnd, status) VALUES ($1, $2, 'ACTIVE')",
        [paymentId, payment.amountVnd]);
      await client.query(
        `UPDATE payments SET status = 'AWAITING_UNIVERSITY', accept_until = $2,
         request_envelope = $3, request_fingerprint = $4 WHERE id = $1`,
        [paymentId, body.acceptUntil, JSON.stringify(body),
          submissionFingerprint(this.config.PARTNER_BANK_ID, paymentId, body)],
      );
      await this.enqueue(client, paymentId, 'RESOLVE');
    });
  }

  async permitDispatch(paymentId: string): Promise<Dispatch | null> {
    const [row] = await this.db.read<Dispatch>(
      `UPDATE payments SET dispatch_permitted_at = coalesce(dispatch_permitted_at, clock_timestamp())
       WHERE id = $1 AND status = 'AWAITING_UNIVERSITY' RETURNING id AS "paymentId",
       request_envelope AS payload, request_fingerprint AS "requestFingerprint", accept_until AS "acceptUntil"`,
      [paymentId],
    );
    return row ?? null;
  }

  async apply(result: TerminalResult, callback?: Callback): Promise<boolean> {
    if (result.bankId !== this.config.PARTNER_BANK_ID) return false;
    return this.db.transaction(async client => {
      const payment = await this.lockPayment(client, result.paymentId);
      if (!payment || !payment.dispatchPermitted || payment.fingerprint !== result.requestFingerprint) return false;

      if (payment.status !== 'AWAITING_UNIVERSITY') {
        const { rows: [evidence] } = await client.query<{ matches: boolean }>(
          'SELECT outcome_evidence = $2::jsonb AS matches FROM payments WHERE id = $1', [result.paymentId, result],
        );
        if (!evidence.matches) return false;
      }
      if (callback && !await this.recordCallback(client, callback)) return false;
      if (payment.status !== 'AWAITING_UNIVERSITY') return true;

      const { rows: [hold] } = await client.query<{ amount: string }>(
        "SELECT amount_vnd::text AS amount FROM holds WHERE payment_id = $1 AND status = 'ACTIVE' FOR UPDATE",
        [result.paymentId],
      );
      if (!hold || hold.amount !== payment.amountVnd) throw new Error('Payment has no matching active hold');

      const accepted = result.outcome === 'ACCEPTED';
      if (accepted) {
        await client.query('SELECT post_tuition_capture($1, $2)', [result.paymentId, randomUUID()]);
      } else {
        const released = await client.query(
          'UPDATE accounts SET reserved_vnd = reserved_vnd - $2 WHERE id = $1 AND reserved_vnd >= $2',
          [payment.accountId, hold.amount],
        );
        if (released.rowCount !== 1) throw new Error('Hold is not covered');
        await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [result.paymentId]);
      }
      await client.query('UPDATE holds SET status = $2, resolved_at = clock_timestamp() WHERE payment_id = $1',
        [result.paymentId, accepted ? 'CAPTURED' : 'RELEASED']);
      await client.query(
        'UPDATE payments SET status = $2, failure_code = $3, outcome_evidence = $4, completed_at = clock_timestamp() WHERE id = $1',
        [result.paymentId, accepted ? 'SUCCEEDED' : 'FAILED', result.outcome === 'ACCEPTED' ? null : result.code, result],
      );
      if (accepted) await this.enqueue(client, result.paymentId, 'RECEIPT');
      return true;
    });
  }

  async receipt(paymentId: string) {
    const [row] = await this.db.read<{ email: string; amount: string }>(
      "SELECT recipient_email AS email, amount_vnd::text AS amount FROM payments WHERE id = $1 AND status = 'SUCCEEDED'",
      [paymentId],
    );
    return row ?? null;
  }

  private async recordCallback(client: PoolClient, callback: Callback): Promise<boolean> {
    await client.query(
      'INSERT INTO university_inbox (event_id, payment_id, evidence) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING',
      [callback.eventId, callback.result.paymentId, callback.result],
    );
    const { rows: [{ matches }] } = await client.query<{ matches: boolean }>(
      'SELECT evidence = $2::jsonb AS matches FROM university_inbox WHERE event_id = $1',
      [callback.eventId, callback.result],
    );
    return matches;
  }

  private async lockPayment(client: PoolClient, paymentId: string) {
    const { rows: [payment] } = await client.query<Payment>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId", obligation_version AS version,
       amount_vnd::text AS "amountVnd", account_id AS "accountId", status, request_fingerprint AS fingerprint,
       dispatch_permitted_at IS NOT NULL AS "dispatchPermitted" FROM payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    return payment;
  }

  private async fail(client: PoolClient, paymentId: string, code: string) {
    await client.query("UPDATE payments SET status = 'FAILED', failure_code = $2, completed_at = clock_timestamp() WHERE id = $1",
      [paymentId, code]);
  }

  private async enqueue(client: PoolClient, paymentId: string, operation: 'RESOLVE' | 'RECEIPT') {
    await client.query("INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, $3, 'PENDING')",
      [randomUUID(), paymentId, operation]);
  }
}
