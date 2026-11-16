import { describe, expect, it } from 'vitest';
import { KAFKA_TOPICS } from '@ibanking/contracts';
import {
  appendOutboxEvent,
  appendSettlementSignalOutbox,
  formatUtcMicrosecondIso,
  nextAggregateVersion,
  topicForBankingEvent,
  type OutboxSqlRunner,
} from './outbox-event.writer';

function createFakeRunner(occurredAtUs = '2026-11-16T01:02:03.123456Z'): {
  runner: OutboxSqlRunner;
  queries: Array<{ sql: string; params: readonly unknown[] }>;
  executes: Array<{ sql: string; params: readonly unknown[] }>;
} {
  let seq = 0n;
  const queries: Array<{ sql: string; params: readonly unknown[] }> = [];
  const executes: Array<{ sql: string; params: readonly unknown[] }> = [];

  const runner: OutboxSqlRunner = {
    async queryRows<T extends Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<T[]> {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO payer_watermarks')) {
        seq += 1n;
        return [{ payerSeq: seq.toString(), occurredAtUs } as unknown as T];
      }
      if (sql.includes('MAX(aggregate_version)')) {
        return [{ nextVersion: 3 } as unknown as T];
      }
      return [];
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<void> {
      executes.push({ sql, params });
    },
  };

  return { runner, queries, executes };
}

describe('outbox-event.writer', () => {
  const payerId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';
  const paymentId = '33333333-3333-4333-8333-333333333333';
  const obligationId = '44444444-4444-4444-8444-444444444444';

  it('formats JS Date instances to 6-digit UTC microsecond ISO strings', () => {
    expect(formatUtcMicrosecondIso(new Date('2026-11-16T00:00:00.005Z'))).toBe(
      '2026-11-16T00:00:00.005000Z',
    );
    expect(() => formatUtcMicrosecondIso(new Date('invalid'))).toThrow();
  });

  it('routes every domain event type to the expected Kafka topic', () => {
    expect(topicForBankingEvent('banking.payment.initiated.v1')).toBe(KAFKA_TOPICS.PAYMENT_EVENTS);
    expect(topicForBankingEvent('banking.customer.updated.v1')).toBe(KAFKA_TOPICS.CUSTOMER_EVENTS);
    expect(topicForBankingEvent('banking.email.otp-requested.v1')).toBe(
      KAFKA_TOPICS.EMAIL_REQUESTS,
    );
    expect(topicForBankingEvent('banking.email.delivery-recorded.v1')).toBe(
      KAFKA_TOPICS.EMAIL_EVENTS,
    );
  });

  it('allocates monotonic payer_seq, validates schema, and writes partition-keyed outbox_events rows', async () => {
    const { runner, executes } = createFakeRunner();

    const first = await appendOutboxEvent(runner, {
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: paymentId,
      aggregateVersion: 1,
      payerId,
      buildPayload: (occurredAtUs) => ({
        paymentId,
        payerId,
        accountId,
        obligationId,
        obligationVersion: 'v1',
        amountVnd: '500000',
        recipientEmail: 'payer@example.com',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T01:07:03.000000Z',
        createdAt: occurredAtUs,
      }),
    });

    const second = await appendOutboxEvent(runner, {
      eventType: 'banking.email.otp-requested.v1',
      aggregateType: 'EmailJob',
      aggregateId: paymentId,
      aggregateVersion: 1,
      payerId,
      buildPayload: () => ({
        kind: 'OTP_EMAIL',
        paymentId,
        payerId,
        recipientEmail: 'payer@example.com',
        expiresAt: '2026-11-16T01:07:03.000000Z',
      }),
    });

    expect(first.payerSeq).toBe('1');
    expect(second.payerSeq).toBe('2');
    expect(executes).toHaveLength(2);
    expect(executes[0]?.params[7]).toBe(KAFKA_TOPICS.PAYMENT_EVENTS);
    expect(executes[0]?.params[8]).toBe(payerId);
    expect(executes[1]?.params[7]).toBe(KAFKA_TOPICS.EMAIL_REQUESTS);
    expect(JSON.parse(String(executes[1]?.params[9]))).toEqual(second);
  });

  it('rejects malformed payloads via Zod validation before inserting into outbox_events', async () => {
    const { runner, executes } = createFakeRunner();

    await expect(
      appendOutboxEvent(runner, {
        eventType: 'banking.payment.otp-verified.v1',
        aggregateType: 'Payment',
        aggregateId: paymentId,
        aggregateVersion: 2,
        payerId,
        buildPayload: () => ({
          paymentId,
          payerId,
          status: 'PROCESSING',
          verifiedAt: '2026-11-16T01:02:03.123Z',
        }),
      }),
    ).rejects.toThrow();

    expect(executes).toHaveLength(0);
  });

  it('queries nextAggregateVersion safely', async () => {
    const { runner } = createFakeRunner();
    const version = await nextAggregateVersion(runner, 'CustomerAccount', payerId);
    expect(version).toBe(3);
  });

  it('writes settlement wake-up signals with payer_seq = NULL without mutating payer_watermarks', async () => {
    const { runner, queries, executes } = createFakeRunner();
    const signal = await appendSettlementSignalOutbox(runner, {
      signalType: 'banking.settlement.revalidate-requested.v1',
      paymentId,
      payerId,
    });

    expect(signal.signalType).toBe('banking.settlement.revalidate-requested.v1');
    expect(signal.paymentId).toBe(paymentId);
    expect(signal.payerId).toBe(payerId);
    expect(queries.some((q) => q.sql.includes('payer_watermarks'))).toBe(false);
    expect(executes).toHaveLength(1);
    expect(executes[0]?.sql).toContain('NULL');
    expect(executes[0]?.params[5]).toBe(KAFKA_TOPICS.SETTLEMENT_SIGNALS);
    expect(executes[0]?.params[6]).toBe(paymentId);
  });
});
