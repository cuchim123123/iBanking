import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  submissionSchema,
  terminalSchema,
  type OperationStatus,
  type Submission,
  type TerminalResult,
} from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import type {
  CallbackSourcePort,
  ConfirmationDecisionContext,
  ConfirmationReadPort,
  ConfirmationSubmissionContext,
  ConfirmationUnitOfWork,
  LockedConfirmationOperation,
} from '../application/ports/confirmation.ports';
import { ConfirmationOperation, type TerminalDecision } from '../domain/confirmation-operation';
import { TuitionObligation } from '../domain/tuition-obligation';

type OperationRow = {
  fingerprint: string;
  accept_until: Date;
  request_envelope: unknown;
  result: unknown;
};

type ObligationRow = {
  studentId: string;
  amount: string;
  version: string;
  status: string;
};

function parseTerminalResult(raw: unknown): TerminalResult | null {
  if (raw === null || raw === undefined) return null;
  const parsed = terminalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Corrupted terminal result in confirmation_operations');
  }
  return parsed.data;
}

function parseEnvelope(raw: unknown): Submission {
  const parsed = submissionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Corrupted request_envelope in confirmation_operations');
  }
  return parsed.data;
}

/**
 * Infrastructure Adapter for University Tuition Confirmation & Operation Lifecycle.
 * Implements ConfirmationUnitOfWork, ConfirmationReadPort, and CallbackSourcePort.
 */
@Injectable()
export class ConfirmationAdapter
  implements ConfirmationUnitOfWork, ConfirmationReadPort, CallbackSourcePort
{
  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig,
  ) {}

  maxWindowSeconds(): number {
    return this.config.UNIVERSITY_MAX_WINDOW_SECONDS;
  }

  inSubmissionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationSubmissionContext) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (client) => {
      let lockedRow: OperationRow | undefined;

      const context: ConfirmationSubmissionContext = {
        now: () => this.now(client),
        findLocked: async (): Promise<LockedConfirmationOperation | null> => {
          lockedRow = await this.lock(client, bankId, paymentId);
          if (!lockedRow) return null;
          const terminalResult = parseTerminalResult(lockedRow.result);
          const operation = ConfirmationOperation.reconstitute({
            bankId,
            paymentId,
            fingerprint: lockedRow.fingerprint,
            acceptUntil: lockedRow.accept_until,
            requestEnvelope: parseEnvelope(lockedRow.request_envelope),
            result: terminalResult,
          });
          return { operation, terminalResult };
        },
        insertNew: async (operation: ConfirmationOperation) => {
          await client.query(
            `INSERT INTO confirmation_operations (bank_id, payment_id, fingerprint, accept_until, request_envelope, outcome)
             VALUES ($1, $2, $3, $4, $5, 'QUEUED') ON CONFLICT (bank_id, payment_id) DO NOTHING`,
            [
              operation.bankId,
              operation.paymentId,
              operation.fingerprint,
              operation.acceptUntil.toISOString(),
              operation.requestEnvelope,
            ],
          );
        },
        enqueueDecision: () => this.enqueue(client, bankId, paymentId, 'DECIDE'),
        finish: (now: Date, decision: TerminalDecision) => {
          if (!lockedRow) {
            throw new Error('Confirmation operation must be locked before finishing');
          }
          return this.finish(client, bankId, paymentId, lockedRow.fingerprint, now, decision);
        },
      };

      return work(context);
    });
  }

  inDecisionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationDecisionContext) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (client) => {
      let lockedRow: OperationRow | undefined;

      const context: ConfirmationDecisionContext = {
        now: () => this.now(client),
        loadOperation: async () => {
          lockedRow = await this.lock(client, bankId, paymentId);
          if (!lockedRow) return null;
          const terminalResult = parseTerminalResult(lockedRow.result);
          return ConfirmationOperation.reconstitute({
            bankId,
            paymentId,
            fingerprint: lockedRow.fingerprint,
            acceptUntil: lockedRow.accept_until,
            requestEnvelope: parseEnvelope(lockedRow.request_envelope),
            result: terminalResult,
          });
        },
        lockObligation: async (obligationId: string) => {
          const {
            rows: [invoice],
          } = await client.query<ObligationRow>(
            'SELECT mssv AS "studentId", amount_vnd::text AS amount, version, status FROM obligations WHERE id = $1 FOR UPDATE',
            [obligationId],
          );
          if (!invoice) return null;
          return TuitionObligation.reconstitute({
            id: obligationId,
            studentId: invoice.studentId,
            amount: invoice.amount,
            version: invoice.version,
            status: invoice.status === 'PAID' ? 'PAID' : 'OPEN',
          });
        },
        markObligationPaid: async (obligation, acceptedAt, settlementId) => {
          const paid = await client.query(
            "UPDATE obligations SET status = 'PAID' WHERE id = $1 AND status = 'OPEN' AND version = $2 AND amount_vnd = $3",
            [obligation.id, obligation.version, obligation.amountVnd],
          );
          if (paid.rowCount !== 1) throw new Error('Locked obligation changed');
          await client.query(
            'INSERT INTO settlements (id, obligation_id, bank_id, payment_id, accepted_at) VALUES ($1, $2, $3, $4, $5)',
            [settlementId, obligation.id, bankId, paymentId, acceptedAt],
          );
        },
        finish: (now: Date, decision: TerminalDecision) => {
          if (!lockedRow) {
            throw new Error('Confirmation operation must be locked before finishing');
          }
          return this.finish(client, bankId, paymentId, lockedRow.fingerprint, now, decision);
        },
      };

      return work(context);
    });
  }

  async inquire(bankId: string, paymentId: string): Promise<OperationStatus | null> {
    const [row] = await this.db.read<{
      fingerprint: string;
      acceptUntil: Date;
      result: unknown;
    }>(
      `SELECT fingerprint, accept_until AS "acceptUntil", result
       FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2`,
      [bankId, paymentId],
    );
    if (!row) return null;
    const terminal = parseTerminalResult(row.result);
    if (terminal) return terminal;
    return {
      outcome: 'QUEUED',
      bankId,
      paymentId,
      requestFingerprint: row.fingerprint,
      acceptUntil: row.acceptUntil.toISOString(),
    };
  }

  async loadPendingCallback(paymentId: string) {
    const [row] = await this.db.read<{ eventId: string; result: unknown }>(
      `SELECT w.id AS "eventId", c.result FROM work w JOIN confirmation_operations c USING (bank_id, payment_id)
       WHERE w.bank_id = $1 AND w.payment_id = $2 AND w.operation = 'CALLBACK' AND c.result IS NOT NULL`,
      [this.config.PARTNER_BANK_ID, paymentId],
    );
    if (!row) return null;
    const result = parseTerminalResult(row.result);
    return result ? { eventId: row.eventId, result } : null;
  }

  private async lock(client: PoolClient, bankId: string, paymentId: string) {
    const {
      rows: [operation],
    } = await client.query<OperationRow>(
      'SELECT fingerprint, accept_until, request_envelope, result FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE',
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
    decision: TerminalDecision,
  ): Promise<TerminalResult> {
    const result: TerminalResult = {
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
