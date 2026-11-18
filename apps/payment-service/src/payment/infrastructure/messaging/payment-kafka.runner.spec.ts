import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { PaymentKafkaRunner } from './payment-kafka.runner';
import type { PaymentSagaReplyConsumer } from '../../presentation/messaging/payment-saga-reply.consumer';

describe('PaymentKafkaRunner', () => {
  it('instantiates and does not start if brokers are omitted', async () => {
    const mockPool = {} as unknown as Pool;
    const mockConsumer = { handleReply: vi.fn() } as unknown as PaymentSagaReplyConsumer;

    const runner = new PaymentKafkaRunner({
      pool: mockPool,
      consumer: mockConsumer,
    });

    await runner.start();
    await runner.stop();
    expect(mockConsumer.handleReply).not.toHaveBeenCalled();
  });
});
