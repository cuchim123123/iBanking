import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Prisma } from '@prisma/client-tuition';
import {
  KAFKA_TOPICS,
  tuitionDomainEventSchema,
  type TuitionDomainEvent,
  type TuitionEventType,
} from '@ibanking/contracts';

export function formatUtcMicrosecondIso(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
}

export interface TuitionOutboxSqlRunner {
  execute(sql: string, params: unknown[]): Promise<void>;
  queryRows<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]>;
}

export function pgTuitionOutboxRunner(client: PoolClient): TuitionOutboxSqlRunner {
  return {
    execute: async (sql, params) => {
      await client.query(sql, params);
    },
    queryRows: async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
      (await client.query<T>(sql, params)).rows,
  };
}

export function prismaTuitionOutboxRunner(tx: Prisma.TransactionClient): TuitionOutboxSqlRunner {
  return {
    execute: async (sql, params) => {
      await tx.$executeRawUnsafe(sql, ...params);
    },
    queryRows: <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
      tx.$queryRawUnsafe<T[]>(sql, ...params),
  };
}

export async function nextTuitionAggregateVersion(
  runner: TuitionOutboxSqlRunner,
  aggregateId: string,
): Promise<number> {
  await runner.execute(
    "SELECT pg_advisory_xact_lock(hashtextextended('tuition-outbox:' || $1, 0))",
    [aggregateId],
  );
  const rows = await runner.queryRows<{ nextVersion: number }>(
    `SELECT (COALESCE(MAX(aggregate_version), 0) + 1)::int AS "nextVersion"
     FROM outbox_events
     WHERE aggregate_type = 'TuitionObligation'
       AND aggregate_id = $1::uuid`,
    [aggregateId],
  );
  const nextVersion = Number(rows[0]?.nextVersion ?? 1);
  if (!Number.isInteger(nextVersion) || nextVersion <= 0) {
    throw new Error(`Invalid tuition aggregateVersion for ${aggregateId}`);
  }
  return nextVersion;
}

export async function appendTuitionOutboxEvent<E extends TuitionEventType>(
  runner: TuitionOutboxSqlRunner,
  draft: {
    readonly eventType: E;
    readonly obligationId: string;
    readonly aggregateVersion: number;
    readonly occurredAtUs: string;
    readonly partitionKey: string;
    readonly payload: Extract<TuitionDomainEvent, { eventType: E }>['payload'];
  },
): Promise<TuitionDomainEvent> {
  const event = tuitionDomainEventSchema.parse({
    eventId: randomUUID().toLowerCase(),
    schemaVersion: 1,
    eventType: draft.eventType,
    aggregateType: 'TuitionObligation',
    aggregateId: draft.obligationId,
    aggregateVersion: draft.aggregateVersion,
    occurredAtUs: draft.occurredAtUs,
    payload: draft.payload,
  });

  await runner.execute(
    `INSERT INTO outbox_events (
       id, aggregate_type, aggregate_id, aggregate_version,
       event_type, topic, partition_key, payload, occurred_at
     )
     VALUES ($1::uuid, $2, $3::uuid, $4::bigint, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
    [
      event.eventId,
      event.aggregateType,
      event.aggregateId,
      event.aggregateVersion,
      event.eventType,
      KAFKA_TOPICS.TUITION_EVENTS,
      draft.partitionKey,
      JSON.stringify(event),
      event.occurredAtUs,
    ],
  );

  return event;
}
