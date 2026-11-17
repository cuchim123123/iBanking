import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { Postgres } from '@ibanking/runtime/postgres';
import { WorkOperations } from '@ibanking/runtime/work-operations';
import { ReadConcern, ReadPreference } from 'mongodb';
import {
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
} from '../../database/mongo-read.service';
import {
  appendOutboxEvent,
  appendSettlementSignalOutbox,
  nextAggregateVersion,
  pgOutboxRunner,
} from '../../database/outbox-event.writer';
import type {
  CrashBarrierStatus,
  DurabilityDataset,
  DurabilityInspectionResult,
  DurabilityInspectorPort,
  DurabilityRow,
} from '../application/ports/durability-inspector.port';

interface ActiveBarrier {
  readonly target: 'journal_entries' | 'holds';
  readonly expiresAt: string;
  readonly release: () => void;
  readonly done: Promise<void>;
}

@Injectable()
export class PostgresDurabilityInspectorAdapter
  implements DurabilityInspectorPort, OnApplicationShutdown
{
  private activeBarrier: ActiveBarrier | null = null;

  constructor(
    private readonly db: Postgres,
    private readonly mongoRead: MongoReadService,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.releaseBarrier();
  }

  getBarrierStatus(): CrashBarrierStatus {
    if (!this.activeBarrier) {
      return { active: false, target: null, expiresAt: null };
    }
    return {
      active: true,
      target: this.activeBarrier.target,
      expiresAt: this.activeBarrier.expiresAt,
    };
  }

  async holdBarrier(
    target: 'journal_entries' | 'holds',
    durationSeconds: number,
  ): Promise<CrashBarrierStatus> {
    await this.releaseBarrier();

    const clampedSeconds = Math.min(Math.max(durationSeconds, 5), 25);
    const expiresAt = new Date(Date.now() + clampedSeconds * 1000).toISOString();
    let releaseFn = () => {};
    const releaseSignal = new Promise<void>((resolve) => {
      releaseFn = resolve;
    });
    let lockedResolve = () => {};
    let lockedReject: (err: unknown) => void = () => {};
    const lockedReady = new Promise<void>((resolve, reject) => {
      lockedResolve = resolve;
      lockedReject = reject;
    });

    const lockSql =
      target === 'journal_entries'
        ? 'LOCK TABLE journal_entries IN SHARE MODE'
        : 'LOCK TABLE holds IN SHARE MODE';

    const done = this.db
      .transaction(async (client) => {
        await client.query("SET LOCAL statement_timeout = '30000ms'");
        await client.query(lockSql);
        lockedResolve();
        await Promise.race([
          releaseSignal,
          new Promise<void>((resolve) => setTimeout(resolve, clampedSeconds * 1000)),
        ]);
      })
      .catch((err) => {
        lockedReject(err);
      })
      .finally(() => {
        if (this.activeBarrier?.done === done) {
          this.activeBarrier = null;
        }
      });

    this.activeBarrier = {
      target,
      expiresAt,
      release: releaseFn,
      done,
    };

    await lockedReady;
    return this.getBarrierStatus();
  }

  async releaseBarrier(): Promise<CrashBarrierStatus> {
    const current = this.activeBarrier;
    if (!current) {
      return { active: false, target: null, expiresAt: null };
    }
    this.activeBarrier = null;
    current.release();
    await current.done.catch(() => undefined);
    return { active: false, target: null, expiresAt: null };
  }

  async inspect(
    dataset: DurabilityDataset,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const queriedAt = new Date().toISOString();
    switch (dataset) {
      case 'payments':
        return this.inspectPayments(queriedAt, paymentId);
      case 'balances':
        return this.inspectBalances(queriedAt, paymentId);
      case 'holds':
        return this.inspectHolds(queriedAt, paymentId);
      case 'work':
        return this.inspectWork(queriedAt, paymentId);
      case 'journals':
        return this.inspectJournals(queriedAt, paymentId);
      case 'university':
        return this.inspectUniversity(queriedAt, paymentId);
      case 'outbox_events':
        return this.inspectOutboxEvents(queriedAt, paymentId);
      case 'notifications':
        return this.inspectNotifications(queriedAt, paymentId);
      case 'mongo':
        return this.inspectMongo(queriedAt, paymentId);
      case 'inbox_quarantine':
        return this.inspectInboxAndQuarantine(queriedAt, paymentId);
    }
  }

  async redriveWork(
    workId: string,
    reason: string,
  ): Promise<{ workId: string; rescheduled: boolean }> {
    const workOps = new WorkOperations(this.db, 'outbox');
    const rescheduled = await workOps.redrive(
      workId,
      'durability-ui',
      reason,
      async (client, item) => {
        const runner = pgOutboxRunner(client);
        if (item.operation === 'RECEIPT') {
          await client.query(
            `UPDATE email_deliveries
           SET status = 'FAILED',
               last_error = NULL,
               updated_at = clock_timestamp()
           WHERE dedupe_key = $1
             AND status = 'DLQ'`,
            [`RECEIPT_EMAIL:${item.paymentId}`],
          );
          if (this.config.EMAIL_TRANSPORT_MODE === 'kafka') {
            const {
              rows: [payment],
            } = await client.query<{
              payerId: string;
              recipientEmail: string;
              amountVnd: string;
              completedAtUs: string;
            }>(
              `SELECT a.customer_id::text AS "payerId",
                    p.recipient_email AS "recipientEmail",
                    p.amount_vnd::text AS "amountVnd",
                    to_char(COALESCE(p.completed_at, clock_timestamp()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"
             FROM payments p
             JOIN accounts a ON a.id = p.account_id
             WHERE p.id = $1::uuid
               AND p.status = 'SUCCEEDED'`,
              [item.paymentId],
            );
            if (payment) {
              const aggregateVersion = await nextAggregateVersion(
                runner,
                'EmailJob',
                item.paymentId,
                'banking.email.receipt-requested.v1',
              );
              await appendOutboxEvent(runner, {
                eventType: 'banking.email.receipt-requested.v1',
                aggregateType: 'EmailJob',
                aggregateId: item.paymentId,
                aggregateVersion,
                payerId: payment.payerId,
                buildPayload: () => ({
                  kind: 'RECEIPT_EMAIL',
                  paymentId: item.paymentId,
                  payerId: payment.payerId,
                  recipientEmail: payment.recipientEmail,
                  amountVnd: payment.amountVnd,
                  completedAt: payment.completedAtUs,
                }),
              });
            }
          }
          return;
        }

        if (
          (item.operation === 'REVALIDATE' || item.operation === 'RESOLVE') &&
          this.config.SETTLEMENT_TRANSPORT_MODE === 'kafka'
        ) {
          const {
            rows: [row],
          } = await client.query<{ payerId: string }>(
            `SELECT a.customer_id::text AS "payerId"
           FROM payments p
           JOIN accounts a ON a.id = p.account_id
           WHERE p.id = $1::uuid`,
            [item.paymentId],
          );
          if (row) {
            const signalType =
              item.operation === 'REVALIDATE'
                ? 'banking.settlement.revalidate-requested.v1'
                : 'banking.settlement.resolve-requested.v1';
            const aggregateVersion = await nextAggregateVersion(
              runner,
              'SettlementSignal',
              item.paymentId,
              signalType,
            );
            await appendSettlementSignalOutbox(runner, {
              signalType,
              paymentId: item.paymentId,
              payerId: row.payerId,
              aggregateVersion,
            });
          }
        }
      },
    );

    return { workId, rescheduled };
  }

  async replayCallback(
    paymentId: string,
    mode: 'duplicate' | 'tampered',
  ): Promise<{
    httpStatus: number;
    mode: 'duplicate' | 'tampered';
    eventId: string;
    paymentId: string;
  }> {
    const [row] = await this.db.read<{
      evidence: Record<string, unknown> | null;
      inboxEventId: string | null;
    }>(
      `SELECT p.outcome_evidence AS evidence,
              (SELECT ui.event_id::text FROM university_inbox ui WHERE ui.payment_id = p.id LIMIT 1) AS "inboxEventId"
       FROM payments p
       WHERE p.id = $1::uuid`,
      [paymentId],
    );
    if (!row?.evidence) {
      throw apiError(
        404,
        'EVIDENCE_NOT_FOUND',
        'Payment has no terminal University outcome_evidence to replay',
      );
    }

    const eventId = mode === 'duplicate' ? (row.inboxEventId ?? uuidv7()) : uuidv7();
    const resultPayload =
      mode === 'tampered' ? { ...row.evidence, settlementId: uuidv7() } : { ...row.evidence };

    const response = await fetch(
      `http://127.0.0.1:${this.config.PORT}/internal/v1/university/tuition-outcomes`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.TUITION_CALLBACK_TOKEN}`,
          'content-type': 'application/json',
          connection: 'close',
        },
        body: JSON.stringify({
          eventId,
          result: resultPayload,
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    await response.body?.cancel();

    return {
      httpStatus: response.status,
      mode,
      eventId,
      paymentId,
    };
  }

  private async inspectPayments(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'payment_id',
      'mssv',
      'obligation_id',
      'amount_vnd',
      'status',
      'failure_code',
      'otp_delivery_status',
      'otp_status',
      'failed_attempts',
      'otp_expires_at',
      'dispatch_permitted_at',
      'accept_until',
      'version',
      'created_at',
      'completed_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         p.id::text AS payment_id,
         p.mssv AS mssv,
         p.obligation_id::text AS obligation_id,
         p.amount_vnd::text AS amount_vnd,
         p.status AS status,
         p.failure_code AS failure_code,
         p.otp_delivery_status AS otp_delivery_status,
         c.status AS otp_status,
         c.failed_attempts AS failed_attempts,
         to_char(c.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS otp_expires_at,
         to_char(p.dispatch_permitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS dispatch_permitted_at,
         to_char(p.accept_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS accept_until,
         p.version AS version,
         to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
         to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS completed_at
       FROM payments p
       LEFT JOIN LATERAL (
         SELECT status, failed_attempts, expires_at
         FROM otp_challenges oc
         WHERE oc.payment_id = p.id
         ORDER BY oc.created_at DESC
         LIMIT 1
       ) c ON true
       WHERE ($1::uuid IS NULL OR p.id = $1::uuid)
       ORDER BY p.created_at DESC
       LIMIT 25`,
      [paymentId ?? null],
    );

    return { dataset: 'payments', queriedAt, columns, rows };
  }

  private async inspectBalances(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'account_id',
      'username',
      'role',
      'posted_balance_vnd',
      'reserved_vnd',
      'available_vnd',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         a.id::text AS account_id,
         c.username AS username,
         a.role AS role,
         a.posted_balance_vnd::text AS posted_balance_vnd,
         a.reserved_vnd::text AS reserved_vnd,
         (a.posted_balance_vnd - a.reserved_vnd)::text AS available_vnd
       FROM accounts a
       LEFT JOIN customers c ON c.id = a.customer_id
       WHERE (
         $1::uuid IS NULL
         OR a.role = 'TUITION_POSTING'
         OR a.id IN (SELECT account_id FROM payments WHERE id = $1::uuid)
       )
       ORDER BY a.role ASC, c.username ASC NULLS LAST`,
      [paymentId ?? null],
    );

    return { dataset: 'balances', queriedAt, columns, rows };
  }

  private async inspectHolds(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'payment_id',
      'obligation_id',
      'guard_active',
      'hold_status',
      'amount_vnd',
      'created_at',
      'resolved_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         p.id::text AS payment_id,
         p.obligation_id::text AS obligation_id,
         (og.payment_id IS NOT NULL) AS guard_active,
         h.status AS hold_status,
         COALESCE(h.amount_vnd, p.amount_vnd)::text AS amount_vnd,
         to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
         to_char(h.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS resolved_at
       FROM payments p
       LEFT JOIN holds h ON h.payment_id = p.id
       LEFT JOIN obligation_guards og ON og.payment_id = p.id
       WHERE ($1::uuid IS NULL OR p.id = $1::uuid)
         AND (h.payment_id IS NOT NULL OR og.payment_id IS NOT NULL OR $1::uuid IS NOT NULL)
       ORDER BY COALESCE(h.created_at, p.created_at) DESC
       LIMIT 25`,
      [paymentId ?? null],
    );

    return { dataset: 'holds', queriedAt, columns, rows };
  }

  private async inspectWork(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'work_id',
      'payment_id',
      'operation',
      'status',
      'attempts',
      'claim_token',
      'lease_until',
      'next_attempt_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         w.id::text AS work_id,
         w.payment_id::text AS payment_id,
         w.operation AS operation,
         w.status AS status,
         w.attempts AS attempts,
         w.claim_token::text AS claim_token,
         to_char(w.lease_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS lease_until,
         to_char(w.next_attempt_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS next_attempt_at
       FROM outbox w
       JOIN payments p ON p.id = w.payment_id
       WHERE ($1::uuid IS NULL OR w.payment_id = $1::uuid)
       ORDER BY p.created_at DESC, w.operation ASC
       LIMIT 40`,
      [paymentId ?? null],
    );

    return { dataset: 'work', queriedAt, columns, rows };
  }

  private async inspectJournals(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'journal_id',
      'payment_id',
      'operation',
      'account_id',
      'account_role',
      'signed_amount_vnd',
      'created_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         j.id::text AS journal_id,
         j.payment_id::text AS payment_id,
         j.operation AS operation,
         je.account_id::text AS account_id,
         a.role AS account_role,
         je.signed_amount_vnd::text AS signed_amount_vnd,
         to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM journals j
       JOIN journal_entries je ON je.journal_id = j.id
       JOIN accounts a ON a.id = je.account_id
       WHERE ($1::uuid IS NULL OR j.payment_id = $1::uuid)
       ORDER BY j.created_at DESC, a.role ASC
       LIMIT 40`,
      [paymentId ?? null],
    );

    return { dataset: 'journals', queriedAt, columns, rows };
  }

  private async inspectUniversity(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'payment_id',
      'obligation_id',
      'mssv',
      'obligation_status',
      'amount_vnd',
      'version',
      'confirmation_outcome',
      'settlement_id',
      'export_position',
      'decide_status',
      'decide_attempts',
      'callback_status',
      'callback_attempts',
      'accepted_at',
    ] as const;

    const url = new URL('/v1/admin/durability/tuition', this.config.TUITION_BASE_URL);
    if (paymentId) {
      url.searchParams.set('paymentId', paymentId);
    }

    try {
      const response = await fetch(url, {
        headers: {
          authorization: `Bearer ${this.config.ADMIN_API_TOKEN ?? ''}`,
          connection: 'close',
        },
        signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return {
          dataset: 'university',
          queriedAt,
          columns: ['tuition_service', 'http_status', 'detail'],
          rows: [
            {
              tuition_service: 'UNAVAILABLE',
              http_status: response.status,
              detail: `Tuition returned HTTP ${response.status}`,
            },
          ],
        };
      }
      const body = (await response.json()) as { items?: DurabilityRow[] };
      return {
        dataset: 'university',
        queriedAt,
        columns,
        rows: body.items ?? [],
      };
    } catch (error) {
      return {
        dataset: 'university',
        queriedAt,
        columns: ['tuition_service', 'reachable', 'error'],
        rows: [
          {
            tuition_service: this.config.TUITION_BASE_URL,
            reachable: false,
            error: error instanceof Error ? error.message : 'Connection failed',
          },
        ],
      };
    }
  }

  private async inspectOutboxEvents(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'event_id',
      'aggregate_type',
      'aggregate_id',
      'aggregate_version',
      'payer_seq',
      'event_type',
      'topic',
      'occurred_at',
      'slot_active',
      'confirmed_flush_lsn',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         oe.id::text AS event_id,
         oe.aggregate_type AS aggregate_type,
         oe.aggregate_id::text AS aggregate_id,
         oe.aggregate_version AS aggregate_version,
         oe.payer_seq::text AS payer_seq,
         oe.event_type AS event_type,
         oe.topic AS topic,
         to_char(oe.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
         s.active AS slot_active,
         s.confirmed_flush_lsn::text AS confirmed_flush_lsn
       FROM outbox_events oe
       LEFT JOIN pg_replication_slots s ON s.slot_name = 'debezium_outbox_slot'
       WHERE ($1::uuid IS NULL OR oe.aggregate_id = $1::uuid)
       ORDER BY oe.occurred_at DESC
       LIMIT 35`,
      [paymentId ?? null],
    );

    return { dataset: 'outbox_events', queriedAt, columns, rows };
  }

  private async inspectNotifications(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'payment_id',
      'kind',
      'dedupe_key',
      'delivery_status',
      'attempts',
      'last_error',
      'outbox_work_id',
      'outbox_status',
      'ciphertext_present',
      'redrive_count',
      'updated_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         p.id::text AS payment_id,
         ed.kind AS kind,
         ed.dedupe_key AS dedupe_key,
         COALESCE(ed.status, p.otp_delivery_status) AS delivery_status,
         COALESCE(ed.attempts, oo.attempts, ob.attempts, 0) AS attempts,
         ed.last_error AS last_error,
         CASE WHEN ed.kind = 'RECEIPT_EMAIL' THEN ob.id::text ELSE oo.id::text END AS outbox_work_id,
         CASE WHEN ed.kind = 'RECEIPT_EMAIL' THEN ob.status ELSE oo.status END AS outbox_status,
         CASE WHEN ed.kind = 'RECEIPT_EMAIL' THEN NULL ELSE (oo.encrypted_otp IS NOT NULL) END AS ciphertext_present,
         (
           SELECT count(*)::int
           FROM work_redrives wr
           WHERE wr.work_id = ob.id
         ) AS redrive_count,
         to_char(COALESCE(ed.updated_at, p.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
       FROM payments p
       LEFT JOIN email_deliveries ed ON ed.payment_id = p.id
       LEFT JOIN otp_outbox oo ON oo.payment_id = p.id
       LEFT JOIN outbox ob ON ob.payment_id = p.id AND ob.operation = 'RECEIPT'
       WHERE ($1::uuid IS NULL OR p.id = $1::uuid)
       ORDER BY p.created_at DESC, ed.kind ASC NULLS LAST
       LIMIT 35`,
      [paymentId ?? null],
    );

    return { dataset: 'notifications', queriedAt, columns, rows };
  }

  private async inspectMongo(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'payer_id',
      'pg_last_seq',
      'mongo_status',
      'mongo_max_contiguous_seq',
      'mongo_buffered_seqs',
      'mongo_generation',
      'read_route',
      'payment_id',
      'projected_status',
      'projected_tuition_status',
      'projected_receipt_status',
      'timeline_steps',
    ] as const;

    const pgRows = await this.db.read<{
      payerId: string;
      pgLastSeq: string;
      paymentId: string;
    }>(
      `SELECT
         a.customer_id::text AS "payerId",
         COALESCE(pw.last_seq, 0)::text AS "pgLastSeq",
         p.id::text AS "paymentId"
       FROM payments p
       JOIN accounts a ON a.id = p.account_id
       LEFT JOIN payer_watermarks pw ON pw.payer_id = a.customer_id
       WHERE ($1::uuid IS NULL OR p.id = $1::uuid)
       ORDER BY p.created_at DESC
       LIMIT 20`,
      [paymentId ?? null],
    );

    if (!this.mongoRead.isConfigured()) {
      return {
        dataset: 'mongo',
        queriedAt,
        columns,
        rows: pgRows.map((r) => ({
          payer_id: r.payerId,
          pg_last_seq: r.pgLastSeq,
          mongo_status: 'UNCONFIGURED',
          mongo_max_contiguous_seq: null,
          mongo_buffered_seqs: null,
          mongo_generation: null,
          read_route: 'write-fallback',
          payment_id: r.paymentId,
          projected_status: null,
          projected_tuition_status: null,
          projected_receipt_status: null,
          timeline_steps: null,
        })),
      };
    }

    try {
      await this.mongoRead.ensureConnected();
      const watermarkCol = this.mongoRead.collection<PayerProjectionWatermarkDocument>(
        MONGO_COLLECTIONS.PAYER_WATERMARKS,
      );
      const casesCol = this.mongoRead.collection<PaymentHistoryCaseDocument>(
        MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
      );

      const rows: DurabilityRow[] = [];
      for (const item of pgRows) {
        const [wm, doc] = await Promise.all([
          watermarkCol.findOne(
            { _id: item.payerId },
            { readPreference: ReadPreference.primary, readConcern: new ReadConcern('majority') },
          ),
          casesCol.findOne(
            { _id: item.paymentId },
            { readPreference: ReadPreference.primary, readConcern: new ReadConcern('majority') },
          ),
        ]);
        const mongoSeq = wm ? (bsonLongToString(wm.maxContiguousSeq) ?? '0') : '0';
        const buffered = wm?.bufferedSeqs?.map((b) => bsonLongToString(b)).join(',') || '';
        const caughtUp = BigInt(mongoSeq) >= BigInt(item.pgLastSeq);

        rows.push({
          payer_id: item.payerId,
          pg_last_seq: item.pgLastSeq,
          mongo_status: 'ONLINE',
          mongo_max_contiguous_seq: mongoSeq,
          mongo_buffered_seqs: buffered || null,
          mongo_generation: wm?.generation ?? null,
          read_route: caughtUp ? 'read-db' : 'write-fallback (watermark_lag)',
          payment_id: item.paymentId,
          projected_status: doc?.status ?? null,
          projected_tuition_status: doc?.tuition?.status ?? null,
          projected_receipt_status: doc?.receiptDeliveryStatus ?? null,
          timeline_steps: doc?.timeline ? doc.timeline.length : null,
        });
      }

      return { dataset: 'mongo', queriedAt, columns, rows };
    } catch {
      return {
        dataset: 'mongo',
        queriedAt,
        columns,
        rows: pgRows.map((r) => ({
          payer_id: r.payerId,
          pg_last_seq: r.pgLastSeq,
          mongo_status: 'OFFLINE',
          mongo_max_contiguous_seq: null,
          mongo_buffered_seqs: null,
          mongo_generation: null,
          read_route: 'write-fallback (read_db_error)',
          payment_id: r.paymentId,
          projected_status: null,
          projected_tuition_status: null,
          projected_receipt_status: null,
          timeline_steps: null,
        })),
      };
    }
  }

  private async inspectInboxAndQuarantine(
    queriedAt: string,
    paymentId?: string,
  ): Promise<DurabilityInspectionResult> {
    const columns = [
      'record_type',
      'id_or_digest',
      'payment_id',
      'source',
      'reason',
      'outcome',
      'settlement_id',
      'recorded_at',
    ] as const;

    const rows = await this.db.read<DurabilityRow>(
      `SELECT
         'INBOX' AS record_type,
         ui.event_id::text AS id_or_digest,
         ui.payment_id::text AS payment_id,
         'CALLBACK' AS source,
         NULL::text AS reason,
         ui.evidence->>'outcome' AS outcome,
         ui.evidence->>'settlementId' AS settlement_id,
         ui.evidence->>'recordedAt' AS recorded_at
       FROM university_inbox ui
       WHERE ($1::uuid IS NULL OR ui.payment_id = $1::uuid)
       UNION ALL
       SELECT
         'QUARANTINE' AS record_type,
         LEFT(sq.digest, 16) AS id_or_digest,
         sq.payment_id::text AS payment_id,
         sq.source AS source,
         sq.reason AS reason,
         sq.evidence->>'outcome' AS outcome,
         sq.evidence->>'settlementId' AS settlement_id,
         to_char(sq.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at
       FROM settlement_quarantine sq
       WHERE ($1::uuid IS NULL OR sq.payment_id = $1::uuid)
       ORDER BY recorded_at DESC NULLS LAST
       LIMIT 35`,
      [paymentId ?? null],
    );

    return { dataset: 'inbox_quarantine', queriedAt, columns, rows };
  }
}
