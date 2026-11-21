import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { KafkaProducer } from './kafka';
import { TransactionalOutboxRelay } from './outbox-relay';

describe('TransactionalOutboxRelay', () => {
  it('rejects disallowed outbox table names', () => {
    const mockPool = {} as unknown as Pool;
    const mockProducer = {} as unknown as KafkaProducer;

    expect(
      () =>
        new TransactionalOutboxRelay({
          pool: mockPool,
          producer: mockProducer,
          tableName: 'evil_table; DROP TABLE accounts;--',
        }),
    ).toThrow(/Disallowed outbox table name/);
  });

  it('acquires leader advisory lock and relays unpublished rows to Kafka producer', async () => {
    const mockSend = vi
      .fn()
      .mockResolvedValue([{ topicName: 'test.topic', partition: 0, errorCode: 0 }]);
    const mockProducer: Partial<KafkaProducer> = {
      send: mockSend,
    };

    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ rows: [{ locked: true }] }); // pg_try_advisory_lock
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          id: '01933df5-0000-7000-8000-000000000001',
          topic: 'banking.account.commands.v1',
          partition_key: 'acc-1',
          payload: { commandId: 'cmd-1', amount: 50000 },
          relay_attempts: 0,
        },
      ],
    }); // SELECT
    queryMock.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE published_at

    const mockClient = {
      query: queryMock,
      release: vi.fn(),
      on: vi.fn(),
    };

    const mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as Pool;

    const relay = new TransactionalOutboxRelay({
      pool: mockPool,
      producer: mockProducer as KafkaProducer,
      tableName: 'account_outbox_events',
      pollIntervalMs: 50,
      batchSize: 10,
    });

    const hasMore = await relay.relayBatch();

    expect(mockSend).toHaveBeenCalledWith({
      topic: 'banking.account.commands.v1',
      messages: [
        {
          key: 'acc-1',
          value: JSON.stringify({ commandId: 'cmd-1', amount: 50000 }),
        },
      ],
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE account_outbox_events'),
      [['01933df5-0000-7000-8000-000000000001']],
    );
    expect(hasMore).toBe(false);
    await relay.stop();
  });

  it('returns false when advisory lock is held by another replica', async () => {
    const mockSend = vi.fn();
    const mockProducer: Partial<KafkaProducer> = { send: mockSend };

    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ rows: [{ locked: false }] }); // pg_try_advisory_lock false

    const mockClient = {
      query: queryMock,
      release: vi.fn(),
      on: vi.fn(),
    };
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as Pool;

    const relay = new TransactionalOutboxRelay({
      pool: mockPool,
      producer: mockProducer as KafkaProducer,
      tableName: 'payment_outbox_events',
    });

    const hasMore = await relay.relayBatch();
    expect(hasMore).toBe(false);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('marks succeeded topics published while backing off failed topics', async () => {
    const mockSend = vi
      .fn()
      .mockResolvedValueOnce([{ topicName: 'topic.ok', partition: 0, errorCode: 0 }])
      .mockRejectedValueOnce(new Error('Broker transport error'));
    const mockProducer: Partial<KafkaProducer> = { send: mockSend };

    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ rows: [{ locked: true }] }); // pg_try_advisory_lock
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          id: '01933df5-0000-7000-8000-000000000001',
          topic: 'banking.payment.events.v1',
          partition_key: 'payer-1',
          payload: { ok: true },
          relay_attempts: 0,
        },
        {
          id: '01933df5-0000-7000-8000-000000000002',
          topic: 'banking.email.requests.v1',
          partition_key: 'payer-1',
          payload: { ok: false },
          relay_attempts: 1,
        },
      ],
    }); // SELECT
    queryMock.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE published_at for topic 1
    queryMock.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE relay_attempts for topic 2

    const mockClient = {
      query: queryMock,
      release: vi.fn(),
      on: vi.fn(),
    };
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as Pool;

    const relay = new TransactionalOutboxRelay({
      pool: mockPool,
      producer: mockProducer as KafkaProducer,
      tableName: 'payment_outbox_events',
      maxRelayAttempts: 5,
    });

    await relay.relayBatch();

    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining('SET published_at = clock_timestamp()'),
      [['01933df5-0000-7000-8000-000000000001']],
    );
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining('SET relay_attempts = COALESCE(relay_attempts, 0) + 1'),
      [['01933df5-0000-7000-8000-000000000002'], 'Broker transport error', 5],
    );
  });
});
