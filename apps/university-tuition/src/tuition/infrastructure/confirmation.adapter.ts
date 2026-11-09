import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OperationStatus, Submission, TerminalResult } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { Postgres } from '@ibanking/runtime/postgres';
import { PrismaService } from '../../database/prisma.service';
import type {
  Admission,
  ConfirmationPort,
  ConfirmationReadPort,
} from '../application/ports/confirmation.ports';
import { ConfirmationOperation, type TerminalDecision } from '../domain/confirmation-operation';
import { TuitionObligation } from '../domain/tuition-obligation';

type Operation = {
  fingerprint: string;
  accept_until: Date;
  request_envelope: Submission;
  result: TerminalResult | null;
};
type Decision =
  | { outcome: 'ACCEPTED'; settlementId: string }
  | { outcome: 'REJECTED'; code: Extract<TerminalResult, { outcome: 'REJECTED' }>['code'] }
  | { outcome: 'CLOSED'; code: 'ACCEPTANCE_WINDOW_ELAPSED' };
const closed = { outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' } as const;

/**
 * Infrastructure Adapter for University Tuition Confirmation & Operation Lifecycle.
 * Implements ConfirmationPort and ConfirmationReadPort.
 */
@Injectable()
export class ConfirmationAdapter implements ConfirmationPort, ConfirmationReadPort {
  private readonly prisma: PrismaService;

  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig,
    @Optional() @Inject(PrismaService) prisma?: PrismaService,
  ) {
    this.prisma = prisma ?? new PrismaService(config);
  }

  async submit(
    bankId: string,
    paymentId: string,
    body: Submission,
    close: boolean,
  ): Promise<Admission> {
    const fingerprint = submissionFingerprint(bankId, paymentId, body);
    return this.db.transaction(async (client) => {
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
    const operation = await this.prisma.confirmationOperation.findUnique({
      where: {
        bankId_paymentId: { bankId, paymentId },
      },
      select: {
        fingerprint: true,
        acceptUntil: true,
        result: true,
      },
    });
    return operation
      ? this.view(bankId, paymentId, {
          fingerprint: operation.fingerprint,
          accept_until: operation.acceptUntil,
          result: operation.result as unknown as TerminalResult,
          request_envelope: null as unknown as Submission,
        })
      : null;
  }

  async decide(paymentId: string): Promise<void> {
    const bankId = this.config.PARTNER_BANK_ID;
    await this.db.transaction(async (client) => {
      const operation = await this.lock(client, bankId, paymentId);
      if (!operation || operation.result) return;
      const body = operation.request_envelope;
      const {
        rows: [invoice],
      } = await client.query<{ mssv: string; amount: string; version: string; status: string }>(
        'SELECT amount_vnd::text AS amount, version, status, mssv FROM obligations WHERE id = $1 FOR UPDATE',
        [body.obligationId],
      );
      const now = await this.now(client);

      const operationAggregate = ConfirmationOperation.reconstitute({
        bankId,
        paymentId,
        fingerprint: operation.fingerprint,
        acceptUntil: operation.accept_until,
        requestEnvelope: body,
        result: operation.result ? (operation.result as unknown as TerminalDecision) : null,
      });

      const obligationAggregate = invoice
        ? TuitionObligation.reconstitute({
            id: body.obligationId,
            studentId: invoice.mssv,
            amount: invoice.amount,
            version: invoice.version,
            status: invoice.status === 'PAID' ? 'PAID' : 'OPEN',
          })
        : null;

      const decision = operationAggregate.decide(obligationAggregate, now, () => randomUUID());

      if (decision.result.outcome === 'ACCEPTED') {
        const paid = await client.query(
          "UPDATE obligations SET status = 'PAID' WHERE id = $1 AND status = 'OPEN' AND version = $2 AND amount_vnd = $3",
          [body.obligationId, body.expectedVersion, body.amountVnd],
        );
        if (paid.rowCount !== 1) throw new Error('Locked obligation changed');
        await client.query(
          'INSERT INTO settlements (id, obligation_id, bank_id, payment_id, accepted_at) VALUES ($1, $2, $3, $4, $5)',
          [decision.result.settlementId, body.obligationId, bankId, paymentId, now],
        );
      }

      await this.finish(client, bankId, paymentId, operation.fingerprint, now, decision.result);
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
    const {
      rows: [operation],
    } = await client.query<Operation>(
      'SELECT * FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE',
      [bankId, paymentId],
    );
    return operation;
  }

  private async now(client: PoolClient): Promise<Date> {
    const {
      rows: [{ now }],
    } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    return now;
  }

  private view(bankId: string, paymentId: string, operation: Operation): OperationStatus {
    return (
      operation.result ?? {
        outcome: 'QUEUED',
        bankId,
        paymentId,
        requestFingerprint: operation.fingerprint,
        acceptUntil: operation.accept_until.toISOString(),
      }
    );
  }

  private async enqueue(
    client: PoolClient,
    bankId: string,
    paymentId: string,
    kind: 'DECIDE' | 'CALLBACK',
  ) {
    await client.query(
      'INSERT INTO work (id, bank_id, payment_id, operation) VALUES ($1, $2, $3, $4) ON CONFLICT (bank_id, payment_id, operation) DO NOTHING',
      [randomUUID(), bankId, paymentId, kind],
    );
  }

  private async finish(
    client: PoolClient,
    bankId: string,
    paymentId: string,
    requestFingerprint: string,
    now: Date,
    decision: Decision,
  ): Promise<TerminalResult> {
    const result = {
      ...decision,
      bankId,
      paymentId,
      requestFingerprint,
      recordedAt: now.toISOString(),
    };
    await this.enqueue(client, bankId, paymentId, 'CALLBACK');
    await client.query(
      'UPDATE confirmation_operations SET outcome = $3, result = $4 WHERE bank_id = $1 AND payment_id = $2',
      [bankId, paymentId, result.outcome, result],
    );
    return result;
  }
}

export { ConfirmationAdapter as ConfirmationStore };
