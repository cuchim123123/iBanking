import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { uuidv7 } from '@ibanking/contracts';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { Postgres } from '@ibanking/runtime/postgres';
import type {
  ConfirmationDecisionContext,
  ConfirmationSubmissionContext,
  ConfirmationUnitOfWork,
  LockedConfirmationOperation,
} from '../../../application/ports/transactions/confirmation.unit-of-work.port';
import {
  ConfirmationOperation,
  type TerminalDecision,
} from '../../../domain/confirmation-operation';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import { parseEnvelope, parseTerminalResult } from '../mappers/confirmation-persistence.mapper';

type OperationRow = {
  fingerprint: string;
  accept_until: Date;
  request_envelope: unknown;
  result: unknown;
  db_now: Date;
};

type ObligationRow = {
  studentId: string;
  amount: string;
  version: string;
  status: string;
};

/**
 * PostgreSQL Unit of Work managing atomic tuition confirmation admissions and decisions.
 */
@Injectable()
export class PostgresConfirmationUnitOfWork implements ConfirmationUnitOfWork {
  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: TuitionConfig,
  ) {}

  maxWindowSeconds(): number {
    return this.config.TUITION_MAX_WINDOW_SECONDS;
  }

  inSubmissionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationSubmissionContext) => Promise<T>,
  ): Promise<T> {
    return runWithDeadlockRetry(() =>
      this.db.transaction(async (client) => {
        let lockedRow: OperationRow | undefined;
        let cachedDbNow: Date | undefined;

        const mapLocked = (row: OperationRow): LockedConfirmationOperation => {
          const terminalResult = parseTerminalResult(row.result);
          const operation = ConfirmationOperation.reconstitute({
            bankId,
            paymentId,
            fingerprint: row.fingerprint,
            acceptUntil: row.accept_until,
            requestEnvelope: parseEnvelope(row.request_envelope),
            result: terminalResult,
          });
          return { operation, terminalResult };
        };

        const context: ConfirmationSubmissionContext = {
          now: async () => {
            if (cachedDbNow) {
              const current = cachedDbNow;
              cachedDbNow = undefined;
              return current;
            }
            return this.now(client);
          },
          findLocked: async (): Promise<LockedConfirmationOperation | null> => {
            if (lockedRow) {
              return mapLocked(lockedRow);
            }
            lockedRow = await this.lock(client, bankId, paymentId);
            if (!lockedRow) return null;
            cachedDbNow = lockedRow.db_now;
            return mapLocked(lockedRow);
          },
          insertNew: async (operation: ConfirmationOperation) => {
            const { rows } = await client.query<OperationRow>(
              `INSERT INTO confirmation_operations (bank_id, payment_id, fingerprint, accept_until, request_envelope, outcome)
               VALUES ($1, $2, $3, $4, $5, 'QUEUED')
               ON CONFLICT (bank_id, payment_id) DO NOTHING
               RETURNING fingerprint, accept_until, request_envelope, result, clock_timestamp() AS db_now`,
              [
                operation.bankId,
                operation.paymentId,
                operation.fingerprint,
                operation.acceptUntil.toISOString(),
                operation.requestEnvelope,
              ],
            );
            if (rows[0]) {
              lockedRow = rows[0];
              cachedDbNow = rows[0].db_now;
            }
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
      }),
    );
  }

  inDecisionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationDecisionContext) => Promise<T>,
  ): Promise<T> {
    return runWithDeadlockRetry(() =>
      this.db.transaction(async (client) => {
        let lockedRow: OperationRow | undefined;
        let cachedDbNow: Date | undefined;

        const context: ConfirmationDecisionContext = {
          now: async () => {
            if (cachedDbNow) {
              const current = cachedDbNow;
              cachedDbNow = undefined;
              return current;
            }
            return this.now(client);
          },
          loadOperation: async () => {
            lockedRow = await this.lock(client, bankId, paymentId);
            if (!lockedRow) return null;
            cachedDbNow = lockedRow.db_now;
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
              `UPDATE obligations
               SET status = 'PAID',
                   tuition_version = tuition_version + 1,
                   updated_at = clock_timestamp()
               WHERE id = $1 AND status = 'OPEN' AND version = $2 AND amount_vnd = $3`,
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
      }),
    );
  }

  private async lock(client: PoolClient, bankId: string, paymentId: string) {
    const {
      rows: [operation],
    } = await client.query<OperationRow>(
      'SELECT fingerprint, accept_until, request_envelope, result, clock_timestamp() AS db_now FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE',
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
      [uuidv7(), bankId, paymentId, kind],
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
