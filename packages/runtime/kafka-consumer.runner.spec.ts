import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  computeInboxPayloadHash,
  InboxPayloadConflictError,
  TransactionalKafkaConsumer,
} from './kafka-consumer.runner';
import type { KafkaConsumer, KafkaEachMessagePayload, KafkaProducer } from './kafka';

const testSchema = z.strictObject({
  commandId: z.string().min(1),
  amount: z.number().positive(),
});

describe('TransactionalKafkaConsumer', () => {
  it('computes deterministic SHA-256 payload hash regardless of object key order', () => {
    const hash1 = computeInboxPayloadHash({ b: 2, a: { y: 'yes', x: 1n } });
    const hash2 = computeInboxPayloadHash({ a: { x: '1', y: 'yes' }, b: 2 });
    expect(hash1).toBe(hash2);
  });

  it('validates message, invokes handler, and commits offset (offset + 1)', async () => {
    const commitOffsets = vi.fn().mockResolvedValue(undefined);
    const mockConsumer = { commitOffsets } as unknown as KafkaConsumer;
    const onMessage = vi.fn().mockResolvedValue(undefined);

    const runner = new TransactionalKafkaConsumer({
      consumer: mockConsumer,
      topics: ['test.topic'],
      schema: testSchema,
      onMessage,
    });

    await runner.processMessage({
      topic: 'test.topic',
      partition: 2,
      message: {
        offset: '41',
        key: Buffer.from('key-1'),
        value: Buffer.from(JSON.stringify({ commandId: 'cmd-1', amount: 100 })),
      },
      heartbeat: vi.fn().mockResolvedValue(undefined),
    } as unknown as KafkaEachMessagePayload);

    expect(onMessage).toHaveBeenCalledWith(
      { commandId: 'cmd-1', amount: 100 },
      expect.objectContaining({ topic: 'test.topic', partition: 2, offset: '41', key: 'key-1' }),
    );
    expect(commitOffsets).toHaveBeenCalledWith([
      { topic: 'test.topic', partition: 2, offset: '42' },
    ]);
  });

  it('quarantines poison JSON or schema failures to DLQ and commits offset', async () => {
    const commitOffsets = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn().mockResolvedValue(undefined);
    const mockConsumer = { commitOffsets } as unknown as KafkaConsumer;
    const mockProducer = { send } as unknown as KafkaProducer;
    const onMessage = vi.fn();

    const runner = new TransactionalKafkaConsumer({
      consumer: mockConsumer,
      producer: mockProducer,
      topics: ['test.topic'],
      dlqTopic: 'banking.saga.dlq.v1',
      schema: testSchema,
      onMessage,
    });

    await runner.processMessage({
      topic: 'test.topic',
      partition: 0,
      message: {
        offset: '10',
        key: Buffer.from('key-bad'),
        value: Buffer.from(JSON.stringify({ commandId: 'cmd-1', amount: -50 })),
      },
      heartbeat: vi.fn().mockResolvedValue(undefined),
    } as unknown as KafkaEachMessagePayload);

    expect(onMessage).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'banking.saga.dlq.v1',
      }),
    );
    expect(commitOffsets).toHaveBeenCalledWith([
      { topic: 'test.topic', partition: 0, offset: '11' },
    ]);
  });

  it('quarantines InboxPayloadConflictError to DLQ and commits offset', async () => {
    const commitOffsets = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn().mockResolvedValue(undefined);
    const mockConsumer = { commitOffsets } as unknown as KafkaConsumer;
    const mockProducer = { send } as unknown as KafkaProducer;
    const onMessage = vi
      .fn()
      .mockRejectedValue(new InboxPayloadConflictError('Payload hash mismatch on cmd-1'));

    const runner = new TransactionalKafkaConsumer({
      consumer: mockConsumer,
      producer: mockProducer,
      topics: ['test.topic'],
      dlqTopic: 'banking.saga.dlq.v1',
      schema: testSchema,
      onMessage,
    });

    await runner.processMessage({
      topic: 'test.topic',
      partition: 0,
      message: {
        offset: '15',
        key: Buffer.from('key-conflict'),
        value: Buffer.from(JSON.stringify({ commandId: 'cmd-1', amount: 100 })),
      },
      heartbeat: vi.fn().mockResolvedValue(undefined),
    } as unknown as KafkaEachMessagePayload);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'banking.saga.dlq.v1',
      }),
    );
    expect(commitOffsets).toHaveBeenCalledWith([
      { topic: 'test.topic', partition: 0, offset: '16' },
    ]);
  });

  it('retries transient errors with heartbeat and does NOT commit offset if retries exhaust', async () => {
    const commitOffsets = vi.fn().mockResolvedValue(undefined);
    const heartbeat = vi.fn().mockResolvedValue(undefined);
    const mockConsumer = { commitOffsets } as unknown as KafkaConsumer;
    const onMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('PG deadlock 40P01'))
      .mockResolvedValueOnce(undefined);

    const runner = new TransactionalKafkaConsumer({
      consumer: mockConsumer,
      topics: ['test.topic'],
      schema: testSchema,
      onMessage,
      maxRetries: 2,
      retryBackoffMs: 5,
    });

    await runner.processMessage({
      topic: 'test.topic',
      partition: 1,
      message: {
        offset: '99',
        value: Buffer.from(JSON.stringify({ commandId: 'cmd-1', amount: 100 })),
      },
      heartbeat,
    } as unknown as KafkaEachMessagePayload);

    expect(onMessage).toHaveBeenCalledTimes(2);
    expect(heartbeat).toHaveBeenCalled();
    expect(commitOffsets).toHaveBeenCalledWith([
      { topic: 'test.topic', partition: 1, offset: '100' },
    ]);

    // Now test exhaustion: offset must NOT be committed!
    commitOffsets.mockClear();
    onMessage.mockRejectedValue(new Error('PG connection refused'));

    await expect(
      runner.processMessage({
        topic: 'test.topic',
        partition: 1,
        message: {
          offset: '100',
          value: Buffer.from(JSON.stringify({ commandId: 'cmd-2', amount: 100 })),
        },
        heartbeat,
      } as unknown as KafkaEachMessagePayload),
    ).rejects.toThrow('PG connection refused');

    expect(commitOffsets).not.toHaveBeenCalled();
  });
});
