import { Inject, Injectable } from '@nestjs/common';
import {
  SERVICE_CONFIG,
  runPoolTransaction,
  type HistoryProjectionConfig,
} from '@ibanking/runtime';
import { Pool } from 'pg';
import type { PaymentCaseStatus } from './mongo-read.service';

export interface RebuildCustomerSnapshot {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  version: number;
}

export interface RebuildPaymentSnapshot {
  paymentId: string;
  payerId: string;
  obligationId: string;
  obligationVersion: string;
  studentId: string | null;
  studentName: string | null;
  amountVnd: string;
  status: PaymentCaseStatus;
  failureCode: string | null;
  otpDeliveryStatus: string;
  otpExpiresAt: Date | null;
  createdAt: Date;
  createdAtIso: string;
  completedAt: Date | null;
  completedAtIso: string | null;
  version: number;
  outcomeEvidence?: unknown;
  requestFingerprint?: string | null;
}

export interface RebuildWatermarkSnapshot {
  payerId: string;
  lastSeq: string;
}

export interface RebuildOutboxSnapshot {
  eventId: string;
  eventType: string;
  aggregateId: string;
  aggregateVersion: number;
  payload: unknown;
}

export interface RebuildEmailSnapshot {
  kind: 'OTP_EMAIL' | 'RECEIPT_EMAIL';
  paymentId: string;
  status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';
  lastError: string | null;
}

export interface RebuildAuthoritativeSnapshot {
  customers: RebuildCustomerSnapshot[];
  payments: RebuildPaymentSnapshot[];
  journalsByPaymentId: Map<string, string>;
  emailDeliveries: RebuildEmailSnapshot[];
  watermarks: RebuildWatermarkSnapshot[];
  outboxEvents: RebuildOutboxSnapshot[];
}

@Injectable()
export class PostgresReadModelSnapshot {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: HistoryProjectionConfig) {}

  async load(): Promise<RebuildAuthoritativeSnapshot> {
    if (!this.config.PAYMENT_DATABASE_URL || !this.config.ACCOUNT_DATABASE_URL) {
      throw new Error(
        'PAYMENT_DATABASE_URL and ACCOUNT_DATABASE_URL are required to rebuild from authoritative service DBs',
      );
    }

    const accountPool = new Pool({ connectionString: this.config.ACCOUNT_DATABASE_URL });
    const paymentPool = new Pool({ connectionString: this.config.PAYMENT_DATABASE_URL });
    const ledgerPool = this.config.LEDGER_DATABASE_URL
      ? new Pool({ connectionString: this.config.LEDGER_DATABASE_URL })
      : null;
    const notificationPool = this.config.NOTIFICATION_DATABASE_URL
      ? new Pool({ connectionString: this.config.NOTIFICATION_DATABASE_URL })
      : null;

    try {
      const customers = await accountPool.query<RebuildCustomerSnapshot>(
        `SELECT
             c.id::text AS "customerId",
             a.id::text AS "accountId",
             c.username,
             c.full_name AS "fullName",
             c.email,
             c.phone,
             c.version::int AS "version"
           FROM customers c
           JOIN accounts a ON a.customer_id = c.id AND a.role = 'PAYER'`,
      );
      const payment = await runPoolTransaction(
        paymentPool,
        async (tx) => {
          await tx.query('SET TRANSACTION READ ONLY');
          const paymentsRes = await tx.query<RebuildPaymentSnapshot>(
            `SELECT
             p.id::text AS "paymentId",
             p.payer_id::text AS "payerId",
             p.obligation_id::text AS "obligationId",
             p.obligation_version AS "obligationVersion",
             p.student_id AS "studentId",
             p.beneficiary_name AS "studentName",
             p.amount_vnd::text AS "amountVnd",
             p.status,
             p.failure_code AS "failureCode",
             'REQUESTED'::text AS "otpDeliveryStatus",
             p.otp_expires_at AS "otpExpiresAt",
             p.created_at AS "createdAt",
             to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAtIso",
             p.completed_at AS "completedAt",
             to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtIso",
             p.version::int AS "version",
             p.outcome_evidence AS "outcomeEvidence",
             p.request_fingerprint AS "requestFingerprint"
           FROM payments p
           ORDER BY p.created_at ASC, p.id ASC`,
          );
          const watermarksRes = await tx.query<RebuildWatermarkSnapshot>(
            `SELECT payer_id::text AS "payerId", last_seq::text AS "lastSeq" FROM payer_watermarks`,
          );
          const outboxRes = await tx.query<RebuildOutboxSnapshot>(
            `SELECT
             id::text AS "eventId",
             event_type AS "eventType",
             aggregate_id::text AS "aggregateId",
             aggregate_version::int AS "aggregateVersion",
             payload
           FROM payment_outbox_events
           ORDER BY occurred_at ASC, id ASC`,
          );
          return {
            payments: paymentsRes.rows,
            watermarks: watermarksRes.rows,
            outboxEvents: outboxRes.rows,
          };
        },
        'REPEATABLE READ',
      );

      const journalsByPaymentId = new Map<string, string>();
      if (ledgerPool) {
        const journalRes = await ledgerPool.query<{ paymentId: string; journalId: string }>(
          `SELECT payment_id::text AS "paymentId", id::text AS "journalId"
           FROM journals
           WHERE operation = 'CAPTURE'`,
        );
        for (const row of journalRes.rows) {
          journalsByPaymentId.set(row.paymentId, row.journalId);
        }
      }

      let emailDeliveries: RebuildEmailSnapshot[] = [];
      if (notificationPool) {
        const emailRes = await notificationPool.query<RebuildEmailSnapshot>(
          `SELECT kind, payment_id::text AS "paymentId", status, last_error AS "lastError"
           FROM email_deliveries`,
        );
        emailDeliveries = emailRes.rows;
      }

      return {
        customers: customers.rows,
        ...payment,
        journalsByPaymentId,
        emailDeliveries,
      };
    } finally {
      await Promise.all([
        accountPool.end().catch(() => undefined),
        paymentPool.end().catch(() => undefined),
        ledgerPool?.end().catch(() => undefined),
        notificationPool?.end().catch(() => undefined),
      ]);
    }
  }
}
