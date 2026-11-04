import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { TerminalResult } from '../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import { submissionFingerprint } from '../../../../../packages/runtime/partner-identity';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { Dispatch, EvidenceContext, FinalizationContext, HoldRequest, PaymentFinalizationUnitOfWork, SettlementPort } from '../application/ports/settlement.ports';
import { Payment, type PaymentStatus, type SettlementTransition } from '../domain/payment';

type PaymentRow = HoldRequest & { status: PaymentStatus; accountId: string; fingerprint: string | null; dispatchPermitted: boolean; terminal: TerminalResult | null };

@Injectable()
export class SettlementStore implements SettlementPort, PaymentFinalizationUnitOfWork {
  private readonly logger = new Logger(SettlementStore.name);

  constructor(private readonly db: Postgres, @Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async awaitingHold(paymentId: string): Promise<Payment | null> {
    const [payment] = await this.db.read<HoldRequest>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId", amount_vnd::text AS "amountVnd",
       obligation_version AS version FROM payments WHERE id = $1 AND status = 'PROCESSING'`, [paymentId],
    );
    if (!payment) return null;
    const { obligationId, amountVnd, version } = payment;
    return Payment.reconstitute({
      id: payment.paymentId, status: 'PROCESSING', failureCode: null, challenge: null,
      tuition: { obligationId, amountVnd, version },
    });
  }

  async failBeforeHold(paymentId: string, code: string): Promise<void> {
    await this.db.read("UPDATE payments SET status = 'FAILED', failure_code = $2, completed_at = clock_timestamp() WHERE id = $1 AND status = 'PROCESSING'",
      [paymentId, code]);
  }

  async reserve(paymentId: string): Promise<void> {
    await this.db.transaction(async client => {
      const row = await this.lockPayment(client, paymentId);
      if (!row) return;
      const payment = this.reconstitute(row);
      const request = payment.holdRequest();
      if (!request) return;
      const guard = await client.query(
        'INSERT INTO obligation_guards (obligation_id, payment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [request.obligationId, paymentId],
      );
      if (guard.rowCount !== 1) {
        await this.fail(client, paymentId, payment.declineHold('GUARD_OCCUPIED'));
        return;
      }
      const reserved = await client.query(
        `UPDATE accounts SET reserved_vnd = reserved_vnd + $2
         WHERE id = $1 AND role = 'PAYER' AND posted_balance_vnd - reserved_vnd >= $2`,
        [row.accountId, request.amountVnd],
      );
      if (reserved.rowCount !== 1) {
        await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [paymentId]);
        await this.fail(client, paymentId, payment.declineHold('BALANCE_UNAVAILABLE'));
        return;
      }
      const { rows: [{ deadline }] } = await client.query<{ deadline: Date }>(
        "SELECT clock_timestamp() + $1 * interval '1 second' AS deadline", [this.config.UNIVERSITY_WINDOW_SECONDS],
      );
      const body = payment.placeHold(deadline);
      await client.query("INSERT INTO holds (payment_id, amount_vnd, status) VALUES ($1, $2, 'ACTIVE')",
        [paymentId, body.amountVnd]);
      await client.query(
        `UPDATE payments SET status = $5, accept_until = $2,
         request_envelope = $3, request_fingerprint = $4 WHERE id = $1`,
        [paymentId, body.acceptUntil, JSON.stringify(body),
          submissionFingerprint(this.config.PARTNER_BANK_ID, paymentId, body), payment.status],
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

  finalize<T>(result: TerminalResult, evidence: EvidenceContext, work: (context: FinalizationContext) => Promise<T>): Promise<T> {
    const id = evidence.source === 'CALLBACK' ? result.paymentId : evidence.expectedPaymentId;
    const eventId = evidence.source === 'CALLBACK' ? evidence.eventId : null;
    return this.db.transaction(async client => {
      let row: PaymentRow | undefined;
      return work({
        loadPayment: async () => {
          row = await this.lockPayment(client, id);
          return row ? this.reconstitute(row) : null;
        },
        recordCallback: callbackId => this.recordCallback(client, callbackId, result),
        activeHoldAmount: async () => {
          const { rows: [hold] } = await client.query<{ amount: string }>(
            "SELECT amount_vnd::text AS amount FROM holds WHERE payment_id = $1 AND status = 'ACTIVE' FOR UPDATE", [id],
          );
          return hold?.amount ?? null;
        },
        persist: transition => {
          if (!row) throw new Error('Payment must be locked before persisting settlement');
          return this.persistSettlement(client, row, transition, result);
        },
        completeResolve: () => this.completeResolve(client, id),
        quarantine: reason => this.quarantine(client, id, evidence.source, reason, eventId, result),
      });
    });
  }

  private async persistSettlement(client: PoolClient, payment: PaymentRow, transition: SettlementTransition,
    result: TerminalResult): Promise<boolean> {
    const { paymentId, accountId, amountVnd } = payment;
    if (transition.kind === 'CAPTURE') {
      await client.query('SELECT post_tuition_capture($1, $2)', [paymentId, randomUUID()]);
    } else {
      const released = await client.query(
        'UPDATE accounts SET reserved_vnd = reserved_vnd - $2 WHERE id = $1 AND reserved_vnd >= $2',
        [accountId, amountVnd],
      );
      if (released.rowCount !== 1) return false;
      await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [paymentId]);
    }
    await client.query('UPDATE holds SET status = $2, resolved_at = clock_timestamp() WHERE payment_id = $1',
      [paymentId, transition.holdStatus]);
    await client.query(
      'UPDATE payments SET status = $2, failure_code = $3, outcome_evidence = $4, completed_at = clock_timestamp() WHERE id = $1',
      [paymentId, transition.paymentStatus, transition.failureCode, result],
    );
    if (transition.kind === 'CAPTURE') await this.enqueue(client, paymentId, 'RECEIPT');
    return true;
  }

  async receipt(paymentId: string) {
    const [row] = await this.db.read<{ email: string; amount: string }>(
      "SELECT recipient_email AS email, amount_vnd::text AS amount FROM payments WHERE id = $1 AND status = 'SUCCEEDED'",
      [paymentId],
    );
    return row ?? null;
  }

  private async quarantine(client: PoolClient, paymentId: string, source: EvidenceContext['source'],
    reason: string, eventId: string | null, evidence: TerminalResult): Promise<false> {
    const digest = createHash('sha256').update(JSON.stringify([paymentId, source, reason, eventId, evidence])).digest('hex');
    const { rowCount } = await client.query(
      `INSERT INTO settlement_quarantine (digest, payment_id, source, reason, event_id, evidence)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (digest) DO NOTHING`,
      [digest, paymentId, source, reason, eventId, evidence],
    );
    if (rowCount) this.logger.error({ event: 'settlement_evidence_quarantined', paymentId, source, reason });
    return false;
  }

  private async recordCallback(client: PoolClient, eventId: string, result: TerminalResult): Promise<boolean> {
    await client.query(
      'INSERT INTO university_inbox (event_id, payment_id, evidence) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING',
      [eventId, result.paymentId, result],
    );
    const { rows: [{ matches }] } = await client.query<{ matches: boolean }>(
      'SELECT evidence = $2::jsonb AS matches FROM university_inbox WHERE event_id = $1',
      [eventId, result],
    );
    return matches;
  }

  private async lockPayment(client: PoolClient, paymentId: string) {
    const { rows: [payment] } = await client.query<PaymentRow>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId", obligation_version AS version,
       amount_vnd::text AS "amountVnd", account_id AS "accountId", status, request_fingerprint AS fingerprint,
       dispatch_permitted_at IS NOT NULL AS "dispatchPermitted", outcome_evidence AS terminal FROM payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    return payment;
  }

  private reconstitute(row: PaymentRow): Payment {
    return Payment.reconstitute({
      id: row.paymentId, status: row.status, failureCode: null, challenge: null,
      tuition: { obligationId: row.obligationId, amountVnd: row.amountVnd, version: row.version },
      dispatch: { permitted: row.dispatchPermitted, fingerprint: row.fingerprint, terminal: row.terminal },
    });
  }

  private async fail(client: PoolClient, paymentId: string, code: string) {
    await client.query("UPDATE payments SET status = 'FAILED', failure_code = $2, completed_at = clock_timestamp() WHERE id = $1",
      [paymentId, code]);
  }

  private async completeResolve(client: PoolClient, paymentId: string) {
    await client.query(
      `UPDATE outbox SET status = 'DONE', lease_until = NULL, claim_token = NULL
       WHERE payment_id = $1 AND operation = 'RESOLVE' AND status <> 'DONE'`, [paymentId],
    );
  }

  private async enqueue(client: PoolClient, paymentId: string, operation: 'RESOLVE' | 'RECEIPT') {
    await client.query("INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, $3, 'PENDING')",
      [randomUUID(), paymentId, operation]);
  }
}
