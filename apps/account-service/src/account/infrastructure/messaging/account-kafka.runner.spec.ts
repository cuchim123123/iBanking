import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { AccountKafkaRunner } from './account-kafka.runner';
import type { AccountCommandConsumer } from '../../presentation/messaging/account-command.consumer';

describe('AccountKafkaRunner', () => {
  it('instantiates and does not start if brokers are omitted', async () => {
    const mockPool = {} as unknown as Pool;
    const mockConsumer = { handleCommand: vi.fn() } as unknown as AccountCommandConsumer;

    const runner = new AccountKafkaRunner({
      pool: mockPool,
      consumer: mockConsumer,
    });

    await runner.start();
    await runner.stop();
    expect(mockConsumer.handleCommand).not.toHaveBeenCalled();
  });
});
