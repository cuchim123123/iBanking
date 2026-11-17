import { Injectable } from '@nestjs/common';
import {
  SSE_EVENT_NAMES,
  type BankingDomainEvent,
  type OtpDeliveryState,
  type SseServerEvent,
} from '@ibanking/contracts';
import { Postgres } from '@ibanking/runtime/postgres';
import { normalizePublicPaymentStatus } from '../../../payments/application/shared/normalize-public-payment-status';
import type { PaymentStatus } from '../../../payments/domain/payment.types';
import type { SseCatchupReadPort, SseCatchupResult } from '../../application/ports/sse-stream.port';

interface WalletRow {
  postedBalanceVnd: string;
  reservedVnd: string;
}

interface PaymentSnapshotRow {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: PaymentStatus;
  failureCode: string | null;
  deliveryStatus: OtpDeliveryState;
  completedAt: Date | null;
  otpExpiresAt: Date | null;
  createdAt: Date;
  dbNow: Date;
}

@Injectable()
export class PostgresSseCatchupDao implements SseCatchupReadPort {
  constructor(private readonly db: Postgres) {}

  async loadCatchup(
    payerId: string,
    afterSeq: string | null,
    limit: number,
  ): Promise<SseCatchupResult> {
    if (typeof this.db.transaction === 'function') {
      return this.db.transaction(
        (client) =>
          this.loadCatchupWithReader(
            async <Row extends object>(sql: string, values: unknown[]) =>
              (await client.query<Row>(sql, values)).rows,
            payerId,
            afterSeq,
            limit,
          ),
        'REPEATABLE READ',
      );
    }
    return this.loadCatchupWithReader(
      (sql, values) => this.db.read(sql, values),
      payerId,
      afterSeq,
      limit,
    );
  }

  private async loadCatchupWithReader(
    readRows: <Row extends object>(sql: string, values: unknown[]) => Promise<Row[]>,
    payerId: string,
    afterSeq: string | null,
    limit: number,
  ): Promise<SseCatchupResult> {
    const [watermarkRow] = await readRows<{ lastSeq: string }>(
      `SELECT COALESCE(
         (SELECT last_seq::text FROM payer_watermarks WHERE payer_id = $1::uuid),
         '0'
       ) AS "lastSeq"`,
      [payerId],
    );
    const lastSeq = watermarkRow?.lastSeq ?? '0';
    const events: SseServerEvent[] = [];

    if (afterSeq !== null && BigInt(lastSeq) > BigInt(afterSeq)) {
      const affected = await readRows<{ paymentId: string; maxSeq: string }>(
        `SELECT aggregate_id::text AS "paymentId", MAX(payer_seq)::text AS "maxSeq"
         FROM outbox_events
         WHERE payer_id = $1::uuid
           AND aggregate_type IN ('Payment', 'EmailJob')
           AND payer_seq IS NOT NULL
           AND payer_seq > $2::bigint
         GROUP BY aggregate_id
         ORDER BY MAX(payer_seq) ASC
         LIMIT $3`,
        [payerId, afterSeq, limit],
      );

      for (const item of affected) {
        const paymentEvent = await this.loadPaymentUpdatedEvent(
          payerId,
          item.paymentId,
          item.maxSeq,
          readRows,
        );
        if (paymentEvent) {
          events.push(paymentEvent);
        }
      }
    } else if (afterSeq === null) {
      // Fresh stream connects load any active/in-progress payments so newly opened tabs
      // or post-refresh sessions reconcile live attempts without waiting for an HTTP poll.
      const active = await readRows<{ paymentId: string }>(
        `SELECT p.id::text AS "paymentId"
         FROM payments p
         JOIN accounts a ON a.id = p.account_id
         WHERE a.customer_id = $1::uuid
           AND p.status IN ('PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY')
         ORDER BY p.created_at DESC
         LIMIT $2`,
        [payerId, Math.min(limit, 20)],
      );
      for (const item of active) {
        const paymentEvent = await this.loadPaymentUpdatedEvent(
          payerId,
          item.paymentId,
          lastSeq,
          readRows,
        );
        if (paymentEvent) {
          events.push(paymentEvent);
        }
      }
    }

    const balanceEvent = await this.loadBalanceUpdatedEvent(payerId, lastSeq, readRows);
    if (balanceEvent) {
      events.push(balanceEvent);
    }

    return { lastSeq, events };
  }

  async loadAuthoritativeSnapshotForEvent(
    payerId: string,
    event: BankingDomainEvent,
  ): Promise<SseServerEvent[]> {
    const results: SseServerEvent[] = [];

    switch (event.eventType) {
      case 'banking.customer.created.v1':
      case 'banking.customer.updated.v1': {
        const balanceEvent = await this.loadBalanceUpdatedEvent(payerId, event.payerSeq);
        if (balanceEvent) results.push(balanceEvent);
        return results;
      }

      case 'banking.payment.initiated.v1':
      case 'banking.payment.otp-verified.v1':
      case 'banking.payment.expired.v1': {
        const paymentEvent = await this.loadPaymentUpdatedEvent(
          payerId,
          event.payload.paymentId,
          event.payerSeq,
        );
        if (paymentEvent) results.push(paymentEvent);
        return results;
      }

      case 'banking.email.delivery-recorded.v1': {
        const paymentEvent = await this.loadPaymentUpdatedEvent(
          payerId,
          event.payload.paymentId,
          event.payerSeq,
        );
        if (paymentEvent) results.push(paymentEvent);
        return results;
      }

      case 'banking.payment.hold-placed.v1':
      case 'banking.payment.captured.v1': {
        const [paymentEvent, balanceEvent] = await Promise.all([
          this.loadPaymentUpdatedEvent(payerId, event.payload.paymentId, event.payerSeq),
          this.loadBalanceUpdatedEvent(payerId, event.payerSeq),
        ]);
        if (paymentEvent) results.push(paymentEvent);
        if (balanceEvent) results.push(balanceEvent);
        return results;
      }

      case 'banking.payment.failed.v1': {
        const paymentEvent = await this.loadPaymentUpdatedEvent(
          payerId,
          event.payload.paymentId,
          event.payerSeq,
        );
        if (paymentEvent) results.push(paymentEvent);
        if (event.payload.releasedHold) {
          const balanceEvent = await this.loadBalanceUpdatedEvent(payerId, event.payerSeq);
          if (balanceEvent) results.push(balanceEvent);
        }
        return results;
      }

      case 'banking.email.otp-requested.v1':
      case 'banking.email.receipt-requested.v1':
        return results;
    }
  }

  private async loadPaymentUpdatedEvent(
    payerId: string,
    paymentId: string,
    payerSeq: string,
    readRows: <Row extends object>(sql: string, values: unknown[]) => Promise<Row[]> = (
      sql,
      values,
    ) => this.db.read(sql, values),
  ): Promise<SseServerEvent | null> {
    const [row] = await readRows<PaymentSnapshotRow>(
      `SELECT p.id::text AS "paymentId",
              p.obligation_id::text AS "invoiceId",
              p.amount_vnd::text AS "amountVnd",
              p.status AS status,
              p.failure_code AS "failureCode",
              p.otp_delivery_status AS "deliveryStatus",
              p.completed_at AS "completedAt",
              p.created_at AS "createdAt",
              c.expires_at AS "otpExpiresAt",
              clock_timestamp() AS "dbNow"
       FROM payments p
       JOIN accounts a ON a.id = p.account_id
       LEFT JOIN LATERAL (
         SELECT expires_at
         FROM otp_challenges
         WHERE payment_id = p.id
         ORDER BY created_at DESC
         LIMIT 1
       ) c ON true
       WHERE p.id = $1::uuid
         AND a.customer_id = $2::uuid`,
      [paymentId, payerId],
    );

    if (!row) return null;

    const expiresAt = row.otpExpiresAt ?? row.createdAt;
    const status = normalizePublicPaymentStatus(row.status, expiresAt, row.dbNow);

    return {
      id: payerSeq,
      event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
      data: {
        paymentId: row.paymentId,
        invoiceId: row.invoiceId,
        status,
        deliveryStatus: row.deliveryStatus,
        amountVnd: row.amountVnd,
        payerSeq,
        ...(row.failureCode ? { failureCode: row.failureCode } : {}),
        ...(row.otpExpiresAt ? { otpExpiresAt: row.otpExpiresAt.toISOString() } : {}),
        ...(row.completedAt ? { completedAt: row.completedAt.toISOString() } : {}),
      },
    };
  }

  private async loadBalanceUpdatedEvent(
    payerId: string,
    payerSeq: string,
    readRows: <Row extends object>(sql: string, values: unknown[]) => Promise<Row[]> = (
      sql,
      values,
    ) => this.db.read(sql, values),
  ): Promise<SseServerEvent | null> {
    const [wallet] = await readRows<WalletRow>(
      `SELECT posted_balance_vnd::text AS "postedBalanceVnd",
              reserved_vnd::text AS "reservedVnd"
       FROM accounts
       WHERE customer_id = $1::uuid AND role = 'PAYER'`,
      [payerId],
    );
    if (!wallet) return null;

    const available = BigInt(wallet.postedBalanceVnd) - BigInt(wallet.reservedVnd);
    return {
      id: payerSeq,
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: wallet.postedBalanceVnd,
        availableBalanceVnd: available.toString(),
        payerSeq,
        updatedAt: new Date().toISOString(),
      },
    };
  }
}
