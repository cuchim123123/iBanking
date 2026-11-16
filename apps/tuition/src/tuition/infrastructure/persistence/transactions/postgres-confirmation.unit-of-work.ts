import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import {
  appendTuitionOutboxEvent,
  formatUtcMicrosecondIso,
  nextTuitionAggregateVersion,
  pgTuitionOutboxRunner,
} from '../../../../database/tuition-outbox.writer';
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
};

type ObligationRow = {
  studentId: string;
  amount: string;
  version: string;
  status: string;
};

/**
 * PostgreSQL Unit of Work managing atomic tuition confirmation admissions, decisions,
 * and transactional `tuition.obligation.events.v1` outbox emission.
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
          const inserted = await client.query(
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
          if (inserted.rowCount === 1) {
            await this.emitQueuedEvent(client, operation);
          }
        },
        enqueueDecision: () => this.enqueue(client, bankId, paymentId, 'DECIDE'),
        finish: (now: Date, decision: TerminalDecision) => {
          if (!lockedRow) {
            throw new Error('Confirmation operation must be locked before finishing');
          }
          const envelope = parseEnvelope(lockedRow.request_envelope);
          return this.finish(
            client,
            bankId,
            paymentId,
            lockedRow.fingerprint,
            envelope.obligationId,
            now,
            decision,
          );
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
          const runner = pgTuitionOutboxRunner(client);
          const nextVersion = await nextTuitionAggregateVersion(runner, obligation.id);
          const paid = await client.query<{ updatedAtUs: string }>(
            `UPDATE obligations
             SET status = 'PAID',
                 tuition_version = $4::bigint,
                 updated_at = clock_timestamp()
             WHERE id = $1 AND status = 'OPEN' AND version = $2 AND amount_vnd = $3
             RETURNING to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"`,
            [obligation.id, obligation.version, obligation.amountVnd, nextVersion],
          );
          if (paid.rowCount !== 1) throw new Error('Locked obligation changed');
          await client.query(
            'INSERT INTO settlements (id, obligation_id, bank_id, payment_id, accepted_at) VALUES ($1, $2, $3, $4, $5)',
            [settlementId, obligation.id, bankId, paymentId, acceptedAt],
          );
          await appendTuitionOutboxEvent(runner, {
            eventType: 'tuition.obligation.settled.v1',
            obligationId: obligation.id,
            aggregateVersion: nextVersion,
            occurredAtUs: paid.rows[0]!.updatedAtUs,
            partitionKey: obligation.id,
            payload: {
              obligationId: obligation.id,
              mssv: obligation.studentId.value,
              paymentId,
              bankId,
              settlementId,
              amountVnd: obligation.amountVnd,
              tuitionStatus: 'PAID',
              tuitionVersion: nextVersion,
              settledAt: paid.rows[0]!.updatedAtUs,
            },
          });
        },
        finish: (now: Date, decision: TerminalDecision) => {
          if (!lockedRow) {
            throw new Error('Confirmation operation must be locked before finishing');
          }
          const envelope = parseEnvelope(lockedRow.request_envelope);
          return this.finish(
            client,
            bankId,
            paymentId,
            lockedRow.fingerprint,
            envelope.obligationId,
            now,
            decision,
          );
        },
      };

      return work(context);
    });
  }

  private async emitQueuedEvent(
    client: PoolClient,
    operation: ConfirmationOperation,
  ): Promise<void> {
    const runner = pgTuitionOutboxRunner(client);
    const {
      rows: [obligationRow],
    } = await client.query<{ mssv: string }>('SELECT mssv FROM obligations WHERE id = $1::uuid', [
      operation.requestEnvelope.obligationId,
    ]);
    const nextVersion = await nextTuitionAggregateVersion(
      runner,
      operation.requestEnvelope.obligationId,
    );
    const now = await this.now(client);
    await appendTuitionOutboxEvent(runner, {
      eventType: 'tuition.confirmation.queued.v1',
      obligationId: operation.requestEnvelope.obligationId,
      aggregateVersion: nextVersion,
      occurredAtUs: formatUtcMicrosecondIso(now),
      partitionKey: operation.requestEnvelope.obligationId,
      payload: {
        obligationId: operation.requestEnvelope.obligationId,
        ...(obligationRow?.mssv ? { mssv: obligationRow.mssv } : {}),
        paymentId: operation.paymentId,
        bankId: operation.bankId,
        tuitionStatus: 'CONFIRMING',
        tuitionVersion: nextVersion,
        acceptUntil: formatUtcMicrosecondIso(operation.acceptUntil),
      },
    });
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
    obligationId: string,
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

    if (result.outcome === 'REJECTED' || result.outcome === 'CLOSED') {
      const runner = pgTuitionOutboxRunner(client);
      const {
        rows: [obligationRow],
      } = await client.query<{ mssv: string }>('SELECT mssv FROM obligations WHERE id = $1::uuid', [
        obligationId,
      ]);
      const nextVersion = await nextTuitionAggregateVersion(runner, obligationId);
      const occurredAtUs = formatUtcMicrosecondIso(now);
      await appendTuitionOutboxEvent(runner, {
        eventType:
          result.outcome === 'REJECTED'
            ? 'tuition.confirmation.rejected.v1'
            : 'tuition.confirmation.closed.v1',
        obligationId,
        aggregateVersion: nextVersion,
        occurredAtUs,
        partitionKey: obligationId,
        payload: {
          obligationId,
          ...(obligationRow?.mssv ? { mssv: obligationRow.mssv } : {}),
          paymentId,
          bankId,
          code: result.code,
          tuitionVersion: nextVersion,
          recordedAt: occurredAtUs,
        },
      });
    }

    return result;
  }
}
