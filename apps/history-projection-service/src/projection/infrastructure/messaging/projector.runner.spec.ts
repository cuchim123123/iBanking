import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '@ibanking/runtime/config';
import { ProjectorRunner } from './projector.runner';
import type { ProjectDomainEventHandler } from '../../application/commands/project-domain-event/project-domain-event.handler';

describe('ProjectorRunner', () => {
  const testEnv = {
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
  };

  it('processes valid domain event and invokes handler', async () => {
    const config = loadConfig('history-projection', testEnv);
    const mockHandler: Partial<ProjectDomainEventHandler> = {
      execute: vi.fn(async () => ({ applied: true, maxContiguousSeq: 1n })),
    };

    const runner = new ProjectorRunner(config, mockHandler as unknown as never);

    const validPayload = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 1,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '1',
      occurredAtUs: '2026-11-18T10:00:00.000000Z',
      eventType: 'banking.payment.initiated.v1',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        accountId: '44444444-4444-4444-8444-444444444444',
        obligationId: '55555555-5555-4555-8555-555555555555',
        obligationVersion: 'v1',
        amountVnd: '2000000',
        recipientEmail: 'payer@example.test',
        termsVersion: '2026.1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-18T10:05:00.000000Z',
        createdAt: '2026-11-18T10:00:00.000000Z',
      },
    };

    await runner.handleRawMessage({
      topic: 'banking.payment.events.v1',
      partition: 0,
      offset: '10',
      rawKey: 'payer-1',
      rawValue: JSON.stringify(validPayload),
    });

    expect(mockHandler.execute).toHaveBeenCalledTimes(1);
  });

  it('routes poison message to DLQ when JSON is malformed', async () => {
    const config = loadConfig('history-projection', testEnv);
    const mockHandler: Partial<ProjectDomainEventHandler> = {
      execute: vi.fn(),
    };

    const dlqMessages: { key?: string; value: string }[] = [];
    const mockProducer = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      send: vi.fn(async ({ messages }) => {
        dlqMessages.push(...messages);
      }),
    };
    const mockConsumer = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      subscribe: vi.fn(),
      run: vi.fn(),
      commitOffsets: vi.fn(),
    };

    const mockCreateKafka = vi.fn(() => ({
      producer: () => mockProducer as unknown as never,
      consumer: () => mockConsumer as unknown as never,
    }));

    const runner = new ProjectorRunner(config, mockHandler as unknown as never, {
      createKafka: mockCreateKafka,
    });

    await runner.onApplicationBootstrap();

    await runner.handleRawMessage({
      topic: 'banking.payment.events.v1',
      partition: 0,
      offset: '11',
      rawKey: 'payer-1',
      rawValue: 'not-valid-json{{{',
    });

    expect(mockHandler.execute).not.toHaveBeenCalled();
    expect(dlqMessages).toHaveLength(1);
    expect(JSON.parse(dlqMessages[0].value).reason).toContain('Malformed JSON');

    await runner.onApplicationShutdown();
  });
});
