import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OperationStatus, Submission, TerminalResult } from '../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '../../../../../packages/runtime/config';
import { submissionFingerprint } from '../../../../../packages/runtime/partner-identity';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { Admission, ConfirmationPort, ConfirmationReadPort } from '../application/ports/confirmation.ports';

type Operation = { fingerprint: string; accept_until: Date; request_envelope: Submission; result: TerminalResult | null };
type Decision = { outcome: 'ACCEPTED'; settlementId: string } |
  { outcome: 'REJECTED'; code: Extract<TerminalResult, { outcome: 'REJECTED' }>['code'] } |
  { outcome: 'CLOSED'; code: 'ACCEPTANCE_WINDOW_ELAPSED' };
const closed = { outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' } as const;

@Injectable()
export class ConfirmationStore implements ConfirmationPort, ConfirmationReadPort {
  constructor(private readonly db: Postgres, @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig) {}

  async submit(bankId: string, paymentId: string, body: Submission, close: boolean): Promise<Admission> {
    const fingerprint = submissionFingerprint(bankId, paymentId, body);
    return this.db.transaction(async client => {
      let operation = await this.lock(client, bankId, paymentId);
      if (!operation) {
        const now = await this.now(client);
        const until = Date.parse(body.acceptUntil);
        if (close && until > now.getTime()) return { error: 'TOO_EARLY' };
        if (until - now.getTime() > this.config.UNIVERSITY_MAX_WINDOW_SECONDS * 1000) {
          return { error: 'INVALID_WINDOW' };
        }
        await client.query(
          `INSERT INTO confirmation_operations (bank_id, payment_id, fingerprint, accept_until, request_envelope, outcome)
           VALUES ($1, $2, $3, $4, $5, 'QUEUED') ON CONFLICT (bank_id, payment_id) DO NOTHING`,
          [bankId, paymentId, fingerprint, body.acceptUntil, body],
        );
        operation = await this.lock(client, bankId, paymentId);
      }
      if (!operation) throw new Error('Confirmation operation missing after insert');
      if (operation.fingerprint !== fingerprint) return { error: 'IDEMPOTENCY_CONFLICT' };
      if (operation.result) return operation.result;
      const now = await this.now(client);
      if (now >= operation.accept_until) {
        return this.finish(client, bankId, paymentId, fingerprint, now, closed);
      }
      if (close) return { error: 'TOO_EARLY' };
      await this.enqueue(client, bankId, paymentId, 'DECIDE');
      return this.view(bankId, paymentId, operation);
    });
  }

  async inquire(bankId: string, paymentId: string): Promise<OperationStatus | null> {
    const [operation] = await this.db.read<Operation>(
      'SELECT fingerprint, accept_until, result FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2',
      [bankId, paymentId],
    );
    return operation ? this.view(bankId, paymentId, operation) : null;
  }

  async decide(paymentId: string): Promise<void> {
    const bankId = this.config.PARTNER_BANK_ID;
    await this.db.transaction(async client => {
      const operation = await this.lock(client, bankId, paymentId);
      if (!operation || operation.result) return;
      const body = operation.request_envelope;
      const { rows: [invoice] } = await client.query<{ amount: string; version: string; status: string }>(
        'SELECT amount_vnd::text AS amount, version, status FROM obligations WHERE id = $1 FOR UPDATE',
        [body.obligationId],
      );
      const now = await this.now(client);
      let decision: Decision;
      if (now >= operation.accept_until) decision = closed;
      else if (!invoice) decision = { outcome: 'REJECTED', code: 'OBLIGATION_NOT_FOUND' };
      else if (invoice.status === 'PAID') decision = { outcome: 'REJECTED', code: 'ALREADY_PAID' };
      else if (invoice.version !== body.expectedVersion || invoice.amount !== body.amountVnd) {
        decision = { outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' };
      } else {
        const paid = await client.query(
          "UPDATE obligations SET status = 'PAID' WHERE id = $1 AND status = 'OPEN' AND version = $2 AND amount_vnd = $3",
          [body.obligationId, body.expectedVersion, body.amountVnd],
        );
        if (paid.rowCount !== 1) throw new Error('Locked obligation changed');
        const settlementId = randomUUID();
        await client.query(
          'INSERT INTO settlements (id, obligation_id, bank_id, payment_id, accepted_at) VALUES ($1, $2, $3, $4, $5)',
          [settlementId, body.obligationId, bankId, paymentId, now],
        );
        decision = { outcome: 'ACCEPTED', settlementId };
      }
      await this.finish(client, bankId, paymentId, operation.fingerprint, now, decision);
    });
  }

  async callback(paymentId: string) {
    const [row] = await this.db.read<{ eventId: string; result: TerminalResult }>(
      `SELECT w.id AS "eventId", c.result FROM work w JOIN confirmation_operations c USING (bank_id, payment_id)
       WHERE w.bank_id = $1 AND w.payment_id = $2 AND w.operation = 'CALLBACK' AND c.result IS NOT NULL`,
      [this.config.PARTNER_BANK_ID, paymentId],
    );
    return row ?? null;
  }

  private async lock(client: PoolClient, bankId: string, paymentId: string) {
    const { rows: [operation] } = await client.query<Operation>(
      'SELECT * FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE', [bankId, paymentId],
    );
    return operation;
  }

  private async now(client: PoolClient): Promise<Date> {
    const { rows: [{ now }] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    return now;
  }

  private view(bankId: string, paymentId: string, operation: Operation): OperationStatus {
    return operation.result ?? {
      outcome: 'QUEUED', bankId, paymentId, requestFingerprint: operation.fingerprint,
      acceptUntil: operation.accept_until.toISOString(),
    };
  }

  private async enqueue(client: PoolClient, bankId: string, paymentId: string, kind: 'DECIDE' | 'CALLBACK') {
    await client.query(
      'INSERT INTO work (id, bank_id, payment_id, operation) VALUES ($1, $2, $3, $4) ON CONFLICT (bank_id, payment_id, operation) DO NOTHING',
      [randomUUID(), bankId, paymentId, kind],
    );
  }

  private async finish(client: PoolClient, bankId: string, paymentId: string, requestFingerprint: string,
    now: Date, decision: Decision): Promise<TerminalResult> {
    const result = { ...decision, bankId, paymentId, requestFingerprint, recordedAt: now.toISOString() };
    await client.query(
      'UPDATE confirmation_operations SET outcome = $3, result = $4 WHERE bank_id = $1 AND payment_id = $2',
      [bankId, paymentId, result.outcome, result],
    );
    await this.enqueue(client, bankId, paymentId, 'CALLBACK');
    return result;
  }
}
