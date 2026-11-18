import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { KafkaProducer } from './kafka';
import { TransactionalOutboxRelay } from './outbox-relay';

describe('TransactionalOutboxRelay', () => {
  it('relays unpublished rows from outbox to Kafka producer and marks them published', async () => {
    const mockSend = vi
      .fn()
      .mockResolvedValue([{ topicName: 'test.topic', partition: 0, errorCode: 0 }]);
    const mockProducer: Partial<KafkaProducer> = {
      send: mockSend,
    };

    const queryMock = vi.fn();
    // 1. BEGIN
    // 2. SELECT
    queryMock.mockResolvedValueOnce({ rows: [] }); // BEGIN
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          id: '01933df5-0000-7000-8000-000000000001',
          topic: 'banking.account.commands.v1',
          partition_key: 'acc-1',
          payload: { commandId: 'cmd-1', amount: 50000 },
        },
      ],
    }); // SELECT
    queryMock.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE
    queryMock.mockResolvedValueOnce({ rows: [] }); // COMMIT

    const mockClient = {
      query: queryMock,
      release: vi.fn(),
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
  });

  it('returns false and commits when no pending outbox rows exist', async () => {
    const mockSend = vi.fn();
    const mockProducer: Partial<KafkaProducer> = { send: mockSend };

    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ rows: [] }); // BEGIN
    queryMock.mockResolvedValueOnce({ rows: [] }); // SELECT empty
    queryMock.mockResolvedValueOnce({ rows: [] }); // COMMIT

    const mockClient = {
      query: queryMock,
      release: vi.fn(),
    };
    const mockPool = {
      query: vi.fn(),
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
});
