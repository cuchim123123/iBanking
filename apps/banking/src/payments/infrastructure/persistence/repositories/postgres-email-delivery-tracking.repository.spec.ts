import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type { Postgres } from '@ibanking/runtime/postgres';
import { PostgresEmailDeliveryTrackingRepository } from './postgres-email-delivery-tracking.repository';

function createMockDb(options?: { readRows?: Array<{ status: string }>; payerId?: string }) {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, values?: unknown[]) => {
      queries.push({ sql, values });
      if (sql.includes('INSERT INTO payer_watermarks')) {
        return {
          rows: [{ payerSeq: '9', occurredAtUs: '2026-11-16T01:05:00.123456Z' }],
          rowCount: 1,
        };
      }
      if (sql.includes('MAX(aggregate_version)')) {
        return { rows: [{ nextVersion: 2 }], rowCount: 1 };
      }
      if (sql.includes('UPDATE payments p')) {
        return {
          rows: options?.payerId ? [{ payerId: options.payerId }] : [],
          rowCount: options?.payerId ? 1 : 0,
        };
      }
      return { rows: [], rowCount: 1 };
    }),
  } as unknown as PoolClient;

  const db = {
    read: vi.fn(async () => options?.readRows ?? []),
    transaction: vi.fn(async <T>(work: (c: PoolClient) => Promise<T>) => work(client)),
  } as unknown as Postgres;

  return { db, queries };
}

describe('PostgresEmailDeliveryTrackingRepository', () => {
  const payerId = '11111111-1111-4111-8111-111111111111';
  const paymentId = '22222222-2222-4222-8222-222222222222';

  it('detects terminal email deliveries cleanly via dedupe_key', async () => {
    const empty = createMockDb({ readRows: [] });
    const repoEmpty = new PostgresEmailDeliveryTrackingRepository(empty.db);
    await expect(repoEmpty.isTerminallyHandled('RECEIPT_EMAIL', paymentId)).resolves.toBe(false);

    const terminal = createMockDb({ readRows: [{ status: 'ACCEPTED_BY_SMTP' }] });
    const repoTerminal = new PostgresEmailDeliveryTrackingRepository(terminal.db);
    await expect(repoTerminal.isTerminallyHandled('RECEIPT_EMAIL', paymentId)).resolves.toBe(true);
  });

  it('marks OTP exhausted DLQ, scrubs encrypted_otp, updates payment status, and writes outbox event', async () => {
    const { db, queries } = createMockDb({ payerId });
    const repo = new PostgresEmailDeliveryTrackingRepository(db);

    await repo.recordOtpExhaustedDlq({
      paymentId,
      attempt: 4,
      lastError: 'SMTP down',
    });

    expect(queries.some((q) => q.sql.includes('INSERT INTO email_deliveries'))).toBe(true);
    expect(queries.some((q) => q.sql.includes("status = 'STALLED'"))).toBe(true);
    expect(queries.some((q) => q.sql.includes('INSERT INTO outbox_events'))).toBe(true);

    const paymentUpdateIdx = queries.findIndex((q) => q.sql.includes('UPDATE payments p'));
    const outboxUpdateIdx = queries.findIndex((q) => q.sql.includes('UPDATE otp_outbox'));
    const deliveryUpsertIdx = queries.findIndex((q) =>
      q.sql.includes('INSERT INTO email_deliveries'),
    );
    expect(paymentUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(outboxUpdateIdx).toBeGreaterThan(paymentUpdateIdx);
    expect(deliveryUpsertIdx).toBeGreaterThan(outboxUpdateIdx);
    expect(queries[deliveryUpsertIdx]?.sql).toContain(
      "WHERE email_deliveries.status NOT IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')",
    );
  });

  it('records receipt outcome idempotently and emits delivery-recorded outbox event when requested', async () => {
    const { db, queries } = createMockDb({ payerId });
    const repo = new PostgresEmailDeliveryTrackingRepository(db);

    await repo.recordReceiptOutcome({
      paymentId,
      payerId,
      attempt: 2,
      status: 'ACCEPTED_BY_SMTP',
      emitDeliveryEvent: true,
    });

    const outboxInsert = queries.find((q) => q.sql.includes('INSERT INTO outbox_events'));
    expect(outboxInsert).toBeDefined();
    expect(String(outboxInsert?.values?.[9])).toContain('RECEIPT_EMAIL');
    expect(
      queries.some((q) => q.sql.includes('UPDATE outbox') && q.sql.includes("SET status = 'DONE'")),
    ).toBe(true);
  });

  it('marks receipt outbox row STALLED when receipt email exhausts retries into DLQ', async () => {
    const { db, queries } = createMockDb({ payerId });
    const repo = new PostgresEmailDeliveryTrackingRepository(db);

    await repo.recordReceiptOutcome({
      paymentId,
      payerId,
      attempt: 4,
      status: 'DLQ',
      lastError: 'SMTP connection refused',
      emitDeliveryEvent: true,
    });

    expect(
      queries.some(
        (q) => q.sql.includes('UPDATE outbox') && q.sql.includes("SET status = 'STALLED'"),
      ),
    ).toBe(true);
  });
});
