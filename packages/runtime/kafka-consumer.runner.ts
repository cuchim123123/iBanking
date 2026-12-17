import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { formatUtcMicrosecondIso, SAGA_COMMAND_TOPICS } from '@ibanking/contracts';
import type { z } from 'zod';
import type { KafkaConsumer, KafkaEachMessagePayload, KafkaProducer } from './kafka';

export class InboxPayloadConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InboxPayloadConflictError';
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

export function computeInboxPayloadHash(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload) ?? null);
  return createHash('sha256').update(canonicalJson).digest('hex');
}

export interface TransactionalKafkaConsumerContext {
  key?: string;
  topic: string;
  partition: number;
  offset: string;
  heartbeat: () => Promise<void>;
}

export interface TransactionalKafkaConsumerOptions<T> {
  consumer: KafkaConsumer;
  producer?: KafkaProducer | null;
  topics: string[];
  dlqTopic?: string;
  schema: z.ZodType<T>;
  onMessage: (envelope: T, context: TransactionalKafkaConsumerContext) => Promise<void>;
  maxRetries?: number;
  retryBackoffMs?: number;
  fromBeginning?: boolean;
  loggerName?: string;
}

export class TransactionalKafkaConsumer<T> {
  private readonly logger: Logger;
  private readonly maxRetries: number;
  private readonly retryBackoffMs: number;
  private readonly dlqTopic: string;
  private healthy = false;
  private running = false;

  private retryTimer: NodeJS.Timeout | null = null;
  private retrySleepResolve: (() => void) | null = null;

  constructor(private readonly options: TransactionalKafkaConsumerOptions<T>) {
    this.maxRetries = options.maxRetries ?? 3;
    this.retryBackoffMs = options.retryBackoffMs ?? 150;
    this.dlqTopic = options.dlqTopic ?? SAGA_COMMAND_TOPICS.SAGA_DLQ;
    this.logger = new Logger(options.loggerName ?? 'TransactionalKafkaConsumer');
  }

  isHealthy(): boolean {
    return this.healthy;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    await this.options.consumer.connect();
    await this.options.consumer.subscribe({
      topics: this.options.topics,
    });

    await this.options.consumer.run({
      eachMessage: async (payload) => {
        await this.processMessage(payload);
      },
    });

    this.healthy = true;
    this.logger.log(
      `Started TransactionalKafkaConsumer for topics: ${this.options.topics.join(', ')}`,
    );
  }

  async stop(): Promise<void> {
    this.running = false;
    this.healthy = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.retrySleepResolve) {
      this.retrySleepResolve();
      this.retrySleepResolve = null;
    }
    await this.options.consumer.disconnect().catch(() => {});
  }

  private waitForRetry(delayMs: number): Promise<void> {
    if (delayMs <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.retrySleepResolve = resolve;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.retrySleepResolve = null;
        resolve();
      }, delayMs);
      this.retryTimer.unref?.();
    });
  }

  async processMessage({
    topic,
    partition,
    message,
    heartbeat,
  }: KafkaEachMessagePayload): Promise<void> {
    const nextOffset = (BigInt(message.offset) + 1n).toString();
    if (!message.value) {
      await this.commitOffset(topic, partition, nextOffset);
      return;
    }

    const rawValue = message.value.toString('utf8');
    const rawKey = message.key ? message.key.toString('utf8') : undefined;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawValue);
    } catch (err) {
      await this.sendToDlqAndCommit({
        topic,
        partition,
        offset: message.offset,
        nextOffset,
        reason: `INVALID_JSON: ${(err as Error).message}`,
        rawKey,
        rawValue,
      });
      return;
    }

    const validation = this.options.schema.safeParse(parsedJson);
    if (!validation.success) {
      const reason = `SCHEMA_VALIDATION_FAILED: ${validation.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`;
      await this.sendToDlqAndCommit({
        topic,
        partition,
        offset: message.offset,
        nextOffset,
        reason,
        rawKey,
        rawValue,
      });
      return;
    }

    let attempt = 0;
    while (true) {
      attempt += 1;
      try {
        await this.options.onMessage(validation.data, {
          key: rawKey,
          topic,
          partition,
          offset: message.offset,
          heartbeat,
        });
        await this.commitOffset(topic, partition, nextOffset);
        return;
      } catch (err) {
        if (err instanceof InboxPayloadConflictError) {
          await this.sendToDlqAndCommit({
            topic,
            partition,
            offset: message.offset,
            nextOffset,
            reason: `INBOX_PAYLOAD_CONFLICT: ${err.message}`,
            rawKey,
            rawValue,
          });
          return;
        }

        if (attempt >= this.maxRetries) {
          this.logger.error(
            `Message processing failed after ${attempt} attempts on ${topic}[${partition}]@${message.offset} (offset NOT committed): ${(err as Error).message}`,
          );
          throw err;
        }

        this.logger.warn(
          `Transient error on ${topic}[${partition}]@${message.offset} (attempt ${attempt}/${this.maxRetries}), retrying: ${(err as Error).message}`,
        );
        await heartbeat().catch(() => {});
        await this.waitForRetry(this.retryBackoffMs * attempt);
        if (!this.running && this.healthy) {
          // Stopped while sleeping after start()
          throw err;
        }
        await heartbeat().catch(() => {});
      }
    }
  }

  private async sendToDlqAndCommit(input: {
    topic: string;
    partition: number;
    offset: string;
    nextOffset: string;
    reason: string;
    rawKey?: string;
    rawValue: string;
  }): Promise<void> {
    this.logger.warn(
      `Quarantining message from ${input.topic}[${input.partition}]@${input.offset} to ${this.dlqTopic}: ${input.reason}`,
    );

    if (this.options.producer) {
      const dlqEnvelope = {
        schemaVersion: 1 as const,
        failedAtUs: formatUtcMicrosecondIso(new Date()),
        sourceTopic: input.topic,
        partition: input.partition,
        offset: input.offset,
        reason: input.reason.slice(0, 512),
        ...(input.rawKey !== undefined ? { rawKey: input.rawKey } : {}),
        rawValue: input.rawValue,
      };
      await this.options.producer.send({
        topic: this.dlqTopic,
        messages: [
          {
            key: input.rawKey ?? `${input.topic}:${input.partition}:${input.offset}`,
            value: JSON.stringify(dlqEnvelope),
          },
        ],
      });
    }

    await this.commitOffset(input.topic, input.partition, input.nextOffset);
  }

  private async commitOffset(topic: string, partition: number, nextOffset: string): Promise<void> {
    await this.options.consumer.commitOffsets([
      {
        topic,
        partition,
        offset: nextOffset,
      },
    ]);
  }
}
