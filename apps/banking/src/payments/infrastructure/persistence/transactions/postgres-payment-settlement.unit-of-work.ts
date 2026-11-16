import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { terminalSchema, type TerminalResult } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { Postgres } from '@ibanking/runtime/postgres';
import {
  appendOutboxEvent,
  appendSettlementSignalOutbox,
  formatUtcMicrosecondIso,
  pgOutboxRunner,
} from '../../../../database/outbox-event.writer';
import type {
  Dispatch,
  EvidenceContext,
  FinalizationContext,
  HoldRequest,
  PaymentDispatchPort,
  PaymentFinalizationUnitOfWork,
  PaymentHoldContext,
  PaymentHoldPort,
} from '../../../application/ports/transactions/payment-settlement.unit-of-work.port';
import { Money } from '../../../domain/money';
import { Payment, type PaymentStatus, type SettlementTransition } from '../../../domain/payment';
import { PostgresLedgerPostingRepository } from '../repositories/postgres-ledger-posting.repository';

type PaymentRow = HoldRequest & {
  mssv: string | null;
  status: PaymentStatus;
  failureCode: string | null;
  accountId: string;
  payerId: string | null;
  recipientEmail: string;
  fingerprint: string | null;
  dispatchPermitted: boolean;
  terminal: unknown;
};

/**
 * PostgreSQL Unit of Work managing atomic hold placement, dispatch permission,
 * and final settlement transitions across Banking's payment lifecycle.
 */
@Injectable()
export class PostgresPaymentSettlementUnitOfWork
  implements PaymentHoldPort, PaymentDispatchPort, PaymentFinalizationUnitOfWork
{
  private readonly logger = new Logger(PostgresPaymentSettlementUnitOfWork.name);
  private readonly ledger = new PostgresLedgerPostingRepository();

  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
  ) {}

  async awaitingHold(paymentId: string): Promise<Payment | null> {
    const [row] = await this.db.read<HoldRequest>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId",
       amount_vnd::text AS "amountVnd", obligation_version AS version
       FROM payments WHERE id = $1 AND status = 'PROCESSING'`,
      [paymentId],
    );
    if (!row) return null;
    return Payment.reconstitute({
      id: row.paymentId,
      status: 'PROCESSING',
      failureCode: null,
      challenge: null,
      tuition: {
        obligationId: row.obligationId,
        amountVnd: row.amountVnd,
        version: row.version,
      },
    });
  }

  withHoldTransaction<T>(
    paymentId: string,
    work: (context: PaymentHoldContext) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (client) => {
      let lockedRow: PaymentRow | undefined;
      const context: PaymentHoldContext = {
        lockPayment: async () => {
          lockedRow = await this.lockPayment(client, paymentId);
          return lockedRow ? this.reconstitute(lockedRow) : null;
        },
        claimObligationGuard: async (obligationId: string) => {
          const guard = await client.query(
            'INSERT INTO obligation_guards (obligation_id, payment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [obligationId, paymentId],
          );
          return guard.rowCount === 1;
        },
        reserveFunds: async (amountVnd: string) => {
          if (!lockedRow) throw new Error('Payment must be locked before reserving funds');
          const reserved = await client.query(
            `UPDATE accounts SET reserved_vnd = reserved_vnd + $2
             WHERE id = $1 AND role = 'PAYER' AND posted_balance_vnd - reserved_vnd >= $2`,
            [lockedRow.accountId, amountVnd],
          );
          return reserved.rowCount === 1;
        },
        releaseObligationGuard: async () => {
          await client.query('DELETE FROM obligation_guards WHERE payment_id = $1', [paymentId]);
        },
        acceptUntilDeadline: async () => {
          const {
            rows: [{ deadline }],
          } = await client.query<{ deadline: Date }>(
            "SELECT clock_timestamp() + $1 * interval '1 second' AS deadline",
            [this.config.TUITION_WINDOW_SECONDS],
          );
          return deadline;
        },
        saveHeld: async (payment, body) => {
          if (!lockedRow?.payerId) {
            throw new Error(`Payment ${paymentId} is missing payer linkage while saving hold`);
          }
          const { payerId, obligationId, amountVnd } = lockedRow;
          await client.query(
            "INSERT INTO holds (payment_id, amount_vnd, status) VALUES ($1, $2, 'ACTIVE')",
            [paymentId, body.amountVnd],
          );
          const {
            rows: [updated],
          } = await client.query<{ version: number }>(
            `UPDATE payments SET status = $5, accept_until = $2,
             request_envelope = $3, request_fingerprint = $4, version = version + 1
             WHERE id = $1
             RETURNING version`,
            [
              paymentId,
              body.acceptUntil,
              JSON.stringify(body),
              submissionFingerprint(this.config.PARTNER_BANK_ID, paymentId, body),
              payment.status,
            ],
          );
          await this.enqueue(client, paymentId, 'RESOLVE');
          const runner = pgOutboxRunner(client);
          await appendSettlementSignalOutbox(runner, {
            signalType: 'banking.settlement.resolve-requested.v1',
            paymentId,
            payerId,
          });
          await appendOutboxEvent(runner, {
            eventType: 'banking.payment.hold-placed.v1',
            aggregateType: 'Payment',
            aggregateId: paymentId,
            aggregateVersion: Number(updated.version),
            payerId,
            buildPayload: () => ({
              paymentId,
              payerId,
              obligationId,
              amountVnd,
              status: 'AWAITING_UNIVERSITY',
              acceptUntil: formatUtcMicrosecondIso(new Date(body.acceptUntil)),
            }),
          });
        },
        saveFailed: async (payment) => {
          if (!lockedRow?.payerId) {
            throw new Error(`Payment ${paymentId} is missing payer linkage while saving failure`);
          }
          const { payerId, obligationId, amountVnd } = lockedRow;
          const {
            rows: [updated],
          } = await client.query<{ version: number; completedAtUs: string }>(
            `UPDATE payments
             SET status = $2, failure_code = $3, completed_at = clock_timestamp(), version = version + 1
             WHERE id = $1
             RETURNING version,
                       to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"`,
            [paymentId, payment.status, payment.failureCode],
          );
          await appendOutboxEvent(pgOutboxRunner(client), {
            eventType: 'banking.payment.failed.v1',
            aggregateType: 'Payment',
            aggregateId: paymentId,
            aggregateVersion: Number(updated.version),
            payerId,
            buildPayload: () => ({
              paymentId,
              payerId,
              obligationId,
              amountVnd,
              status: 'FAILED',
              failureCode: payment.failureCode ?? 'HOLD_FAILED',
              releasedHold: false,
              completedAt: updated.completedAtUs,
            }),
          });
        },
      };
      return work(context);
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

  finalize<T>(
    result: TerminalResult,
    evidence: EvidenceContext,
    work: (context: FinalizationContext) => Promise<T>,
  ): Promise<T> {
    const id = evidence.source === 'CALLBACK' ? result.paymentId : evidence.expectedPaymentId;
    const eventId = evidence.source === 'CALLBACK' ? evidence.eventId : null;
    return this.db.transaction(async (client) => {
      let row: PaymentRow | undefined;
      return work({
        loadPayment: async () => {
          row = await this.lockPayment(client, id);
          return row ? this.reconstitute(row) : null;
        },
        recordCallback: (callbackId) => this.recordCallback(client, callbackId, result),
        activeHoldAmount: async () => {
          const {
            rows: [hold],
          } = await client.query<{ amount: string }>(
            "SELECT amount_vnd::text AS amount FROM holds WHERE payment_id = $1 AND status = 'ACTIVE' FOR UPDATE",
            [id],
          );
          return hold ? Money.from(hold.amount) : null;
        },
        persist: (transition) => {
          if (!row) throw new Error('Payment must be locked before persisting settlement');
          return this.persistSettlement(client, row, transition, result);
        },
        completeResolve: () => this.completeResolve(client, id),
        quarantine: (reason) =>
          this.quarantine(client, id, evidence.source, reason, eventId, result),
      });
    });
  }

  private async persistSettlement(
    client: PoolClient,
    payment: PaymentRow,
    transition: SettlementTransition,
    result: TerminalResult,
  ): Promise<boolean> {
    const { paymentId, accountId, amountVnd, payerId, recipientEmail, obligationId, mssv } =
      payment;
    if (!payerId) {
      throw new Error(`Payment ${paymentId} is missing payer linkage while persisting settlement`);
    }

    let journalId: string | null = null;
    if (transition.kind === 'CAPTURE') {
      journalId = await this.ledger.executeCapture(client, {
        paymentId,
        accountId,
        holdAmount: BigInt(amountVnd),
      });
    } else {
      const released = await this.ledger.releaseReservation(client, {
        paymentId,
        accountId,
        amountVnd,
      });
      if (!released) return false;
    }
    await client.query(
      'UPDATE holds SET status = $2, resolved_at = clock_timestamp() WHERE payment_id = $1',
      [paymentId, transition.holdStatus],
    );
    const {
      rows: [updated],
    } = await client.query<{ version: number; completedAtUs: string }>(
      `UPDATE payments
       SET status = $2, failure_code = $3, outcome_evidence = $4,
           completed_at = clock_timestamp(), version = version + 1
       WHERE id = $1
       RETURNING version,
                 to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"`,
      [paymentId, transition.paymentStatus, transition.failureCode, result],
    );

    const runner = pgOutboxRunner(client);
    const aggregateVersion = Number(updated.version);

    if (transition.kind === 'CAPTURE') {
      if (!journalId) {
        throw new Error(`Missing captured journalId for payment ${paymentId}`);
      }
      if (this.config.EMAIL_TRANSPORT_MODE === 'legacy') {
        await this.enqueue(client, paymentId, 'RECEIPT');
      }
      await appendOutboxEvent(runner, {
        eventType: 'banking.payment.captured.v1',
        aggregateType: 'Payment',
        aggregateId: paymentId,
        aggregateVersion,
        payerId,
        buildPayload: () => ({
          paymentId,
          payerId,
          accountId,
          obligationId,
          ...(mssv ? { mssv } : {}),
          amountVnd,
          recipientEmail,
          journalId,
          completedAt: updated.completedAtUs,
        }),
      });
      await appendOutboxEvent(runner, {
        eventType: 'banking.email.receipt-requested.v1',
        aggregateType: 'EmailJob',
        aggregateId: paymentId,
        aggregateVersion: 1,
        payerId,
        buildPayload: () => ({
          kind: 'RECEIPT_EMAIL',
          paymentId,
          payerId,
          recipientEmail,
          amountVnd,
          completedAt: updated.completedAtUs,
        }),
      });
    } else {
      await appendOutboxEvent(runner, {
        eventType: 'banking.payment.failed.v1',
        aggregateType: 'Payment',
        aggregateId: paymentId,
        aggregateVersion,
        payerId,
        buildPayload: () => ({
          paymentId,
          payerId,
          obligationId,
          amountVnd,
          status: 'FAILED',
          failureCode: transition.failureCode ?? 'UNIVERSITY_REJECTED',
          releasedHold: true,
          completedAt: updated.completedAtUs,
        }),
      });
    }
    return true;
  }

  private async quarantine(
    client: PoolClient,
    paymentId: string,
    source: EvidenceContext['source'],
    reason: string,
    eventId: string | null,
    evidence: TerminalResult,
  ): Promise<false> {
    const digest = createHash('sha256')
      .update(JSON.stringify([paymentId, source, reason, eventId, evidence]))
      .digest('hex');
    const { rowCount } = await client.query(
      `INSERT INTO settlement_quarantine (digest, payment_id, source, reason, event_id, evidence)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (digest) DO NOTHING`,
      [digest, paymentId, source, reason, eventId, evidence],
    );
    if (rowCount) {
      this.logger.error({ event: 'settlement_evidence_quarantined', paymentId, source, reason });
    }
    return false;
  }

  private async recordCallback(
    client: PoolClient,
    eventId: string,
    result: TerminalResult,
  ): Promise<boolean> {
    await client.query(
      'INSERT INTO university_inbox (event_id, payment_id, evidence) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING',
      [eventId, result.paymentId, result],
    );
    const {
      rows: [{ matches }],
    } = await client.query<{ matches: boolean }>(
      'SELECT evidence = $2::jsonb AS matches FROM university_inbox WHERE event_id = $1',
      [eventId, result],
    );
    return matches;
  }

  private async lockPayment(client: PoolClient, paymentId: string) {
    const {
      rows: [payment],
    } = await client.query<PaymentRow>(
      `SELECT id AS "paymentId", obligation_id AS "obligationId", mssv, obligation_version AS version,
       amount_vnd::text AS "amountVnd", account_id AS "accountId",
       (SELECT a.customer_id::text FROM accounts a WHERE a.id = account_id) AS "payerId",
       recipient_email AS "recipientEmail", status, failure_code AS "failureCode",
       request_fingerprint AS fingerprint, dispatch_permitted_at IS NOT NULL AS "dispatchPermitted",
       outcome_evidence AS terminal
       FROM payments
       WHERE id = $1
       FOR UPDATE`,
      [paymentId],
    );
    return payment;
  }

  private reconstitute(row: PaymentRow): Payment {
    const parsedTerminal = row.terminal ? terminalSchema.safeParse(row.terminal) : null;
    if (row.terminal && parsedTerminal && !parsedTerminal.success) {
      throw new Error(`Invalid persisted terminal outcome evidence for payment ${row.paymentId}`);
    }
    return Payment.reconstitute({
      id: row.paymentId,
      status: row.status,
      failureCode: row.failureCode,
      challenge: null,
      tuition: {
        obligationId: row.obligationId,
        ...(row.mssv ? { studentId: row.mssv } : {}),
        amountVnd: row.amountVnd,
        version: row.version,
      },
      dispatch: {
        permitted: row.dispatchPermitted,
        fingerprint: row.fingerprint,
        terminal: parsedTerminal?.success ? parsedTerminal.data : null,
      },
    });
  }

  private async completeResolve(client: PoolClient, paymentId: string) {
    await client.query(
      `UPDATE outbox SET status = 'DONE', lease_until = NULL, claim_token = NULL
       WHERE payment_id = $1 AND operation = 'RESOLVE' AND status <> 'DONE'`,
      [paymentId],
    );
  }

  private async enqueue(client: PoolClient, paymentId: string, operation: 'RESOLVE' | 'RECEIPT') {
    await client.query(
      "INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, $3, 'PENDING') ON CONFLICT (payment_id, operation) DO NOTHING",
      [randomUUID(), paymentId, operation],
    );
  }
}
