import type { Prisma } from '@prisma/client-banking';
import type { PoolClient } from 'pg';
import {
  bankingDomainEventSchema,
  KAFKA_TOPICS,
  settlementSignalEventSchema,
  utcMicrosecondIsoSchema,
  uuidv7,
  type BankingDomainEvent,
  type BankingEventType,
  type SettlementSignalEvent,
} from '@ibanking/contracts';

/**
 * Minimal transactional SQL interface shared by raw `pg.PoolClient` and Prisma interactive transactions.
 */
export interface OutboxSqlRunner {
  queryRows<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  execute(sql: string, params?: readonly unknown[]): Promise<void>;
}

/**
 * Wraps a `pg.PoolClient` inside an existing `BEGIN...COMMIT` block as an `OutboxSqlRunner`.
 */
export function pgOutboxRunner(client: PoolClient): OutboxSqlRunner {
  return {
    async queryRows<T extends Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<T[]> {
      const result = await client.query<T>(sql, [...params]);
      return result.rows;
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<void> {
      await client.query(sql, [...params]);
    },
  };
}

/**
 * Wraps a Prisma `TransactionClient` inside `prisma.$transaction(...)` as an `OutboxSqlRunner`.
 */
export function prismaOutboxRunner(tx: Prisma.TransactionClient): OutboxSqlRunner {
  return {
    async queryRows<T extends Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<T[]> {
      return tx.$queryRawUnsafe<T[]>(sql, ...params);
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<void> {
      await tx.$executeRawUnsafe(sql, ...params);
    },
  };
}

/**
 * Formats a JS `Date` into the canonical 6-digit UTC ISO string expected by `utcMicrosecondIsoSchema`.
 */
export function formatUtcMicrosecondIso(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new Error('Cannot format invalid Date to UTC microsecond ISO string');
  }
  const formatted = date.toISOString().replace(/(\.\d{3})Z$/, '$1000Z');
  return utcMicrosecondIsoSchema.parse(formatted);
}

/**
 * Resolves the target Kafka topic for a validated domain event type.
 */
export function topicForBankingEvent(eventType: BankingEventType): string {
  switch (eventType) {
    case 'banking.payment.initiated.v1':
    case 'banking.payment.otp-verified.v1':
    case 'banking.payment.hold-placed.v1':
    case 'banking.payment.failed.v1':
    case 'banking.payment.expired.v1':
    case 'banking.payment.captured.v1':
      return KAFKA_TOPICS.PAYMENT_EVENTS;
    case 'banking.customer.created.v1':
    case 'banking.customer.updated.v1':
      return KAFKA_TOPICS.CUSTOMER_EVENTS;
    case 'banking.email.otp-requested.v1':
    case 'banking.email.receipt-requested.v1':
      return KAFKA_TOPICS.EMAIL_REQUESTS;
    case 'banking.email.delivery-recorded.v1':
      return KAFKA_TOPICS.EMAIL_EVENTS;
    default: {
      const exhaustive: never = eventType;
      throw new Error(`Unsupported banking event type: ${String(exhaustive)}`);
    }
  }
}

export type BankingEventDraft<E extends BankingEventType = BankingEventType> = {
  [K in BankingEventType]: {
    eventId?: string;
    eventType: K;
    aggregateType: Extract<BankingDomainEvent, { eventType: K }>['aggregateType'];
    aggregateId: string;
    aggregateVersion: number;
    payerId: string;
    correlationId?: string;
    buildPayload: (
      occurredAtUs: string,
    ) => Extract<BankingDomainEvent, { eventType: K }>['payload'];
  };
}[E];

/**
 * Computes the next strictly increasing `aggregate_version` from `outbox_events` for aggregates
 * without a dedicated version column (e.g., `CustomerAccount` updates or `EmailJob` outcomes).
 */
export async function nextAggregateVersion(
  runner: OutboxSqlRunner,
  aggregateType: BankingDomainEvent['aggregateType'] | 'SettlementSignal',
  aggregateId: string,
  eventType?: BankingEventType | SettlementSignalEvent['signalType'],
): Promise<number> {
  const rows = eventType
    ? await runner.queryRows<{ nextVersion: number }>(
        `SELECT (COALESCE(MAX(aggregate_version), 0) + 1)::int AS "nextVersion"
         FROM outbox_events
         WHERE aggregate_type = $1
           AND aggregate_id = $2::uuid
           AND event_type = $3`,
        [aggregateType, aggregateId, eventType],
      )
    : await runner.queryRows<{ nextVersion: number }>(
        `SELECT (COALESCE(MAX(aggregate_version), 0) + 1)::int AS "nextVersion"
         FROM outbox_events
         WHERE aggregate_type = $1
           AND aggregate_id = $2::uuid`,
        [aggregateType, aggregateId],
      );

  const nextVersion = Number(rows[0]?.nextVersion ?? 1);
  if (!Number.isInteger(nextVersion) || nextVersion <= 0) {
    throw new Error(`Invalid aggregateVersion computed for ${aggregateType}:${aggregateId}`);
  }
  return nextVersion;
}

/**
 * Atomically allocates a monotonic per-payer sequence in `payer_watermarks`, validates the full
 * domain event envelope with Zod, and inserts the Debezium CDC row into `outbox_events`.
 */
export async function appendOutboxEvent<E extends BankingEventType>(
  runner: OutboxSqlRunner,
  draft: BankingEventDraft<E>,
): Promise<BankingDomainEvent> {
  const watermarkRows = await runner.queryRows<{
    payerSeq: string;
    occurredAtUs: string;
  }>(
    `INSERT INTO payer_watermarks (payer_id, last_seq, updated_at)
     VALUES ($1::uuid, 1, clock_timestamp())
     ON CONFLICT (payer_id) DO UPDATE
     SET last_seq = payer_watermarks.last_seq + 1,
         updated_at = clock_timestamp()
     RETURNING last_seq::text AS "payerSeq",
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAtUs"`,
    [draft.payerId],
  );

  const allocation = watermarkRows[0];
  if (!allocation) {
    throw new Error(`Failed to allocate payer watermark sequence for payer ${draft.payerId}`);
  }

  const eventId = (draft.eventId ?? uuidv7()).toLowerCase();
  const envelopeInput = {
    eventId,
    schemaVersion: 1 as const,
    eventType: draft.eventType,
    aggregateType: draft.aggregateType,
    aggregateId: draft.aggregateId,
    aggregateVersion: draft.aggregateVersion,
    payerId: draft.payerId,
    payerSeq: allocation.payerSeq,
    occurredAtUs: allocation.occurredAtUs,
    ...(draft.correlationId ? { correlationId: draft.correlationId } : {}),
    payload: draft.buildPayload(allocation.occurredAtUs),
  };

  const validated = bankingDomainEventSchema.parse(envelopeInput);
  const topic = topicForBankingEvent(validated.eventType);

  await runner.execute(
    `INSERT INTO outbox_events (
       id,
       aggregate_type,
       aggregate_id,
       aggregate_version,
       payer_id,
       payer_seq,
       event_type,
       topic,
       partition_key,
       payload,
       occurred_at
     )
     VALUES (
       $1::uuid,
       $2,
       $3::uuid,
       $4,
       $5::uuid,
       $6::bigint,
       $7,
       $8,
       $9,
       $10::jsonb,
       $11::timestamptz
     )`,
    [
      validated.eventId,
      validated.aggregateType,
      validated.aggregateId,
      validated.aggregateVersion,
      validated.payerId,
      validated.payerSeq,
      validated.eventType,
      topic,
      validated.payerId,
      JSON.stringify(validated),
      validated.occurredAtUs,
    ],
  );

  return validated;
}

export interface SettlementSignalDraft {
  signalId?: string;
  signalType: SettlementSignalEvent['signalType'];
  paymentId: string;
  payerId: string;
  aggregateVersion?: number;
}

/**
 * Enqueues a settlement wake-up signal (`REVALIDATE` / `RESOLVE`) onto `outbox_events` with
 * `payer_seq = NULL` so Debezium triggers workers immediately without advancing `payer_watermarks`.
 */
export async function appendSettlementSignalOutbox(
  runner: OutboxSqlRunner,
  draft: SettlementSignalDraft,
): Promise<SettlementSignalEvent> {
  const clockRows = await runner.queryRows<{ occurredAtUs: string }>(
    `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAtUs"`,
  );
  const occurredAtUs = clockRows[0]?.occurredAtUs ?? formatUtcMicrosecondIso(new Date());
  const validated = settlementSignalEventSchema.parse({
    signalId: (draft.signalId ?? uuidv7()).toLowerCase(),
    schemaVersion: 1 as const,
    signalType: draft.signalType,
    paymentId: draft.paymentId,
    payerId: draft.payerId,
    occurredAtUs,
  });

  await runner.execute(
    `INSERT INTO outbox_events (
       id,
       aggregate_type,
       aggregate_id,
       aggregate_version,
       payer_id,
       payer_seq,
       event_type,
       topic,
       partition_key,
       payload,
       occurred_at
     )
     VALUES (
       $1::uuid,
       'SettlementSignal',
       $2::uuid,
       $3,
       $4::uuid,
       NULL,
       $5,
       $6,
       $7,
       $8::jsonb,
       $9::timestamptz
     )`,
    [
      validated.signalId,
      validated.paymentId,
      draft.aggregateVersion ?? 1,
      validated.payerId,
      validated.signalType,
      KAFKA_TOPICS.SETTLEMENT_SIGNALS,
      validated.paymentId,
      JSON.stringify(validated),
      validated.occurredAtUs,
    ],
  );

  return validated;
}
