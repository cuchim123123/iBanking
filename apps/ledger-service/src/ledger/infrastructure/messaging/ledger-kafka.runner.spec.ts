import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { LedgerKafkaRunner } from './ledger-kafka.runner';
import type { LedgerCommandConsumer } from '../../presentation/messaging/ledger-command.consumer';

describe('LedgerKafkaRunner', () => {
  it('instantiates and does not start if brokers are omitted', async () => {
    const mockPool = {} as unknown as Pool;
    const mockConsumer = { handleCommand: vi.fn() } as unknown as LedgerCommandConsumer;

    const runner = new LedgerKafkaRunner({
      pool: mockPool,
      consumer: mockConsumer,
    });

    await runner.start();
    await runner.stop();
    expect(mockConsumer.handleCommand).not.toHaveBeenCalled();
  });
});
