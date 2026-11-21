import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import {
  bankingDomainEventSchema,
  emailDlqEnvelopeSchema,
  emailRetryEnvelopeSchema,
  formatUtcMicrosecondIso,
  KAFKA_TOPICS,
  type EmailDlqEnvelope,
  type EmailRequestEvent,
  type EmailRetryEnvelope,
} from '@ibanking/contracts';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  isTransientDatabaseError,
  KafkaLogLevel,
  parseKafkaBrokers,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
  type KafkaProducer,
  type KafkaProducerConfig,
  type NotificationConfig,
} from '@ibanking/runtime';
import type { ProcessEmailJobHandler } from '../../application/commands/process-email-job/process-email-job.handler';

const RETRY_HEARTBEAT_SLICE_MS = 2_000;
const TRANSIENT_DB_RETRY_DELAY_MS = 1_000;

export interface NotificationKafkaClientLike {
  producer(options?: KafkaProducerConfig): KafkaProducer;
  consumer(options: KafkaConsumerConfig): KafkaConsumer;
}

export interface NotificationWorkerDependencies {
  readonly createKafka?: (options: {
    clientId: string;
    brokers: string[];
  }) => NotificationKafkaClientLike;
  readonly now?: () => number;
  readonly sleepMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function defaultSleepMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('Notification worker shutting down'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Notification worker shutting down'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isEmailRequestEvent(value: unknown): value is EmailRequestEvent {
  const parsed = bankingDomainEventSchema.safeParse(value);
  if (!parsed.success) return false;
  return (
    parsed.data.eventType === 'banking.email.otp-requested.v1' ||
    parsed.data.eventType === 'banking.email.receipt-requested.v1'
  );
}

function computeTargetWakeMs(envelope: EmailRetryEnvelope): number {
  if (envelope.originalEvent.eventType === 'banking.email.otp-requested.v1') {
    const otpExpiresMs = Date.parse(envelope.originalEvent.payload.expiresAt);
    if (!Number.isNaN(otpExpiresMs)) {
      return Math.min(envelope.deliverAfterEpochMs, otpExpiresMs);
    }
  }
  return envelope.deliverAfterEpochMs;
}

export class NotificationKafkaRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly createKafka: (options: {
    clientId: string;
    brokers: string[];
  }) => NotificationKafkaClientLike;
  private readonly now: () => number;
  private readonly sleepMs: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly shutdownAbort = new AbortController();

  private producer: KafkaProducer | null = null;
  private consumers: KafkaConsumer[] = [];
  private stopping = false;
  private ready = false;
  private bootstrapped = false;

  constructor(
    private readonly config: NotificationConfig,
    private readonly handler: Pick<ProcessEmailJobHandler, 'execute'>,
    deps: NotificationWorkerDependencies = {},
  ) {
    this.createKafka =
      deps.createKafka ??
      ((options) => createKafkaClient({ ...options, logLevel: KafkaLogLevel.ERROR }));
    this.now = deps.now ?? (() => Date.now());
    this.sleepMs = deps.sleepMs ?? defaultSleepMs;
  }

  isReady(): boolean {
    if (this.config.EMAIL_TRANSPORT_MODE !== 'kafka') {
      return true;
    }
    return this.ready && !this.stopping;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.bootstrapped) {
      return;
    }
    this.bootstrapped = true;

    if (this.config.EMAIL_TRANSPORT_MODE !== 'kafka') {
      this.ready = true;
      return;
    }

    const brokers = parseKafkaBrokers(this.config.KAFKA_BROKERS);
    if (brokers.length === 0) {
      throw new Error('KAFKA_BROKERS is required when EMAIL_TRANSPORT_MODE is kafka');
    }

    const kafka = this.createKafka({
      clientId: this.config.KAFKA_CLIENT_ID,
      brokers,
    });

    const producer = kafka.producer({
      kafkaJS: {
        idempotent: true,
        allowAutoTopicCreation: false,
        retry: { retries: 5 },
      },
    });
    await producer.connect();
    this.producer = producer;

    const specs: ReadonlyArray<{ groupSuffix: string; topic: string }> = [
      { groupSuffix: 'main', topic: KAFKA_TOPICS.EMAIL_REQUESTS },
      { groupSuffix: 'retry-15s', topic: KAFKA_TOPICS.EMAIL_RETRY_15S },
      { groupSuffix: 'retry-60s', topic: KAFKA_TOPICS.EMAIL_RETRY_60S },
    ];

    try {
      for (const spec of specs) {
        const consumer = kafka.consumer({
          kafkaJS: {
            groupId: `${this.config.KAFKA_CLIENT_ID}-${spec.groupSuffix}`,
            sessionTimeout: 30_000,
            heartbeatInterval: 3_000,
            allowAutoTopicCreation: false,
            fromBeginning: true,
            autoCommit: false,
            metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
          },
        });
        await consumer.connect();
        await consumer.subscribe({ topics: [spec.topic] });
        this.consumers.push(consumer);

        await consumer.run({
          eachMessage: async (payload) => {
            await this.processConsumerMessage(consumer, payload);
          },
        });
      }
      this.ready = true;
    } catch (error) {
      await this.shutdownClients();
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.ready = false;
    this.shutdownAbort.abort();
    await this.shutdownClients();
  }

  private async shutdownClients(): Promise<void> {
    const activeConsumers = this.consumers;
    this.consumers = [];
    await Promise.allSettled(activeConsumers.map((consumer) => consumer.disconnect()));

    const activeProducer = this.producer;
    this.producer = null;
    if (activeProducer) {
      await activeProducer.disconnect().catch(() => undefined);
    }
  }

  private async processConsumerMessage(
    consumer: KafkaConsumer,
    { topic, partition, message, heartbeat }: KafkaEachMessagePayload,
  ): Promise<void> {
    const rawKey = message.key ? message.key.toString('utf8') : undefined;
    const rawValue = message.value ? message.value.toString('utf8') : '';

    while (!this.stopping) {
      try {
        await this.handleRawMessage({ topic, rawKey, rawValue, heartbeat });
        const nextOffset = (BigInt(message.offset) + 1n).toString();
        await consumer.commitOffsets([{ topic, partition, offset: nextOffset }]);
        return;
      } catch (error) {
        if (this.stopping || !isTransientDatabaseError(error)) {
          throw error;
        }
        await heartbeat().catch(() => undefined);
        await this.sleepMs(TRANSIENT_DB_RETRY_DELAY_MS, this.shutdownAbort.signal);
      }
    }

    throw new Error('Notification worker shutting down');
  }

  async handleRawMessage(input: {
    topic: string;
    rawKey: string | undefined;
    rawValue: string;
    heartbeat: () => Promise<void>;
  }): Promise<void> {
    if (this.stopping) {
      throw new Error('Notification worker shutting down');
    }

    const parsedInput = this.parseIncomingMessage(input.topic, input.rawValue);
    if (parsedInput.kind === 'poison') {
      await this.publishDlq({
        sourceTopic: input.topic,
        reason: parsedInput.reason,
        attempts: 0,
        rawKey: input.rawKey,
        rawValue: input.rawValue,
      });
      return;
    }

    if (parsedInput.deliverAfterEpochMs !== undefined) {
      await this.waitUntilDue(parsedInput.deliverAfterEpochMs, input.heartbeat);
    }

    const outcome = await this.handler.execute({
      event: parsedInput.event,
      attempt: parsedInput.attempt,
      maxAttempts: this.config.EMAIL_RETRY_MAX_ATTEMPTS,
    });

    switch (outcome.outcome) {
      case 'SENT':
      case 'ALREADY_HANDLED':
      case 'SKIPPED':
        return;
      case 'RETRY': {
        const delayMs =
          outcome.delayTier === '15s'
            ? this.config.EMAIL_RETRY_15S_MS
            : this.config.EMAIL_RETRY_60S_MS;
        const targetTopic =
          outcome.delayTier === '15s' ? KAFKA_TOPICS.EMAIL_RETRY_15S : KAFKA_TOPICS.EMAIL_RETRY_60S;

        const retryEnvelope = emailRetryEnvelopeSchema.parse({
          schemaVersion: 1,
          originalEvent: parsedInput.event,
          attempt: parsedInput.attempt + 1,
          deliverAfterEpochMs: this.now() + delayMs,
          lastError: outcome.reason.slice(0, 256),
        });
        await this.publishJson(targetTopic, parsedInput.event.payerId, retryEnvelope);
        return;
      }
      case 'DLQ': {
        const redactedEvent =
          parsedInput.event.eventType === 'banking.email.otp-requested.v1'
            ? {
                ...parsedInput.event,
                payload: {
                  ...parsedInput.event.payload,
                  recipientEmail: '***@redacted',
                },
              }
            : {
                ...parsedInput.event,
                payload: {
                  ...parsedInput.event.payload,
                  recipientEmail: '***@redacted',
                },
              };
        await this.publishDlq({
          sourceTopic: input.topic,
          reason: outcome.reason,
          attempts: parsedInput.attempt,
          rawKey: input.rawKey ?? parsedInput.event.payerId,
          rawValue: JSON.stringify(redactedEvent),
        });
        return;
      }
      default: {
        const exhaustive: never = outcome;
        throw new Error(`Unsupported email job outcome: ${String(exhaustive)}`);
      }
    }
  }

  private parseIncomingMessage(
    topic: string,
    rawValue: string,
  ):
    | {
        kind: 'valid';
        event: EmailRequestEvent;
        attempt: number;
        deliverAfterEpochMs?: number;
      }
    | { kind: 'poison'; reason: string } {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawValue);
    } catch {
      return { kind: 'poison', reason: 'Malformed JSON payload on email topic' };
    }

    if (topic === KAFKA_TOPICS.EMAIL_REQUESTS) {
      if (!isEmailRequestEvent(decoded)) {
        return { kind: 'poison', reason: 'Payload is not a valid EmailRequestEvent' };
      }
      return { kind: 'valid', event: decoded, attempt: 1 };
    }

    const parsedRetry = emailRetryEnvelopeSchema.safeParse(decoded);
    if (!parsedRetry.success) {
      return { kind: 'poison', reason: 'Payload is not a valid EmailRetryEnvelope' };
    }
    return {
      kind: 'valid',
      event: parsedRetry.data.originalEvent,
      attempt: parsedRetry.data.attempt,
      deliverAfterEpochMs: computeTargetWakeMs(parsedRetry.data),
    };
  }

  private async waitUntilDue(targetWakeMs: number, heartbeat: () => Promise<void>): Promise<void> {
    while (true) {
      if (this.stopping || this.shutdownAbort.signal.aborted) {
        throw new Error('Notification worker shutting down');
      }
      const remainingMs = targetWakeMs - this.now();
      if (remainingMs <= 0) {
        return;
      }
      await this.sleepMs(
        Math.min(remainingMs, RETRY_HEARTBEAT_SLICE_MS),
        this.shutdownAbort.signal,
      );
      await heartbeat().catch(() => undefined);
    }
  }

  private async publishDlq(input: {
    sourceTopic: string;
    reason: string;
    attempts: number;
    rawKey: string | undefined;
    rawValue: string;
  }): Promise<void> {
    const dlqEnvelope: EmailDlqEnvelope = emailDlqEnvelopeSchema.parse({
      schemaVersion: 1,
      failedAtUs: formatUtcMicrosecondIso(new Date(this.now())),
      sourceTopic: input.sourceTopic,
      reason: (input.reason.trim() || 'Email job failed').slice(0, 512),
      attempts: input.attempts,
      ...(input.rawKey !== undefined && input.rawKey.length > 0 ? { rawKey: input.rawKey } : {}),
      rawValue: input.rawValue,
    });
    await this.publishJson(KAFKA_TOPICS.EMAIL_DLQ, input.rawKey ?? 'unknown', dlqEnvelope);
  }

  private async publishJson(topic: string, key: string, payload: unknown): Promise<void> {
    if (!this.producer) {
      throw new Error(`Cannot publish to ${topic}: Kafka producer is not connected`);
    }
    await this.producer.send({
      topic,
      messages: [{ key, value: JSON.stringify(payload) }],
    });
  }
}
