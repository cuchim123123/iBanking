import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import {
  consolidatedProjectionEventSchema,
  formatUtcMicrosecondIso,
  KAFKA_TOPICS,
  projectorDlqEnvelopeSchema,
  type ConsolidatedProjectionEvent,
} from '@ibanking/contracts';
import { parseKafkaBrokers, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import { isTransientDatabaseError } from '@ibanking/runtime/db-errors';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  KafkaLogLevel,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
  type KafkaProducer,
  type KafkaProducerConfig,
} from '@ibanking/runtime/kafka';
import type { ProjectDomainEventHandler } from '../../application/commands/project-domain-event/project-domain-event.handler';

export const PROJECTOR_SOURCE_TOPICS = [
  KAFKA_TOPICS.PAYMENT_EVENTS,
  KAFKA_TOPICS.CUSTOMER_EVENTS,
  KAFKA_TOPICS.ACCOUNT_EVENTS,
  KAFKA_TOPICS.EMAIL_EVENTS,
  KAFKA_TOPICS.EMAIL_REQUESTS,
] as const;

const TRANSIENT_RETRY_DELAY_MS = 1_000;

function defaultSleepMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('Projector worker shutting down'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Projector worker shutting down'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface ProjectorKafkaClientLike {
  producer(options?: KafkaProducerConfig): KafkaProducer;
  consumer(options: KafkaConsumerConfig): KafkaConsumer;
}

export interface ProjectorRunnerDependencies {
  readonly createKafka?: (options: {
    clientId: string;
    brokers: string[];
  }) => ProjectorKafkaClientLike;
  readonly now?: () => number;
  readonly sleepMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Standalone Kafka projection consumer draining distributed event topics
 * to maintain read DB projections in MongoDB and contiguous payer watermarks.
 */
export class ProjectorRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ProjectorRunner.name);
  private readonly createKafka: (options: {
    clientId: string;
    brokers: string[];
  }) => ProjectorKafkaClientLike;
  private readonly now: () => number;
  private readonly sleepMs: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly shutdownAbort = new AbortController();

  private producer: KafkaProducer | null = null;
  private consumer: KafkaConsumer | null = null;
  private stopping = false;
  private ready = false;
  private bootstrapped = false;

  constructor(
    private readonly config: HistoryProjectionConfig,
    private readonly handler: Pick<ProjectDomainEventHandler, 'execute'>,
    deps: ProjectorRunnerDependencies = {},
  ) {
    this.createKafka =
      deps.createKafka ??
      ((options) => createKafkaClient({ ...options, logLevel: KafkaLogLevel.ERROR }));
    this.now = deps.now ?? (() => Date.now());
    this.sleepMs = deps.sleepMs ?? defaultSleepMs;
  }

  isReady(): boolean {
    return !this.stopping && (this.config.READ_MODEL_MODE === 'write' || this.ready);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.bootstrapped) {
      return;
    }
    this.bootstrapped = true;
    if (this.config.READ_MODEL_MODE === 'write') return;

    const brokers = parseKafkaBrokers(this.config.KAFKA_BROKERS);
    if (brokers.length === 0) {
      throw new Error('KAFKA_BROKERS is required for history-projection-service');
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
    const consumer = kafka.consumer({
      kafkaJS: {
        groupId: `${this.config.KAFKA_CLIENT_ID}-group`,
        sessionTimeout: 30_000,
        heartbeatInterval: 3_000,
        allowAutoTopicCreation: false,
        fromBeginning: true,
        autoCommit: false,
        metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
      },
    });

    try {
      await producer.connect();
      this.producer = producer;

      await consumer.connect();
      await consumer.subscribe({ topics: [...PROJECTOR_SOURCE_TOPICS] });
      this.consumer = consumer;

      await consumer.run({
        eachMessage: async (payload) => {
          await this.processConsumerMessage(consumer, payload);
        },
      });
      this.ready = true;
    } catch (error) {
      this.bootstrapped = false;
      await this.shutdownClients();
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.ready = false;
    this.bootstrapped = false;
    this.shutdownAbort.abort();
    await this.shutdownClients();
  }

  private async shutdownClients(): Promise<void> {
    const activeConsumer = this.consumer;
    this.consumer = null;
    if (activeConsumer) {
      await Promise.resolve(activeConsumer.disconnect()).catch(() => undefined);
    }

    const activeProducer = this.producer;
    this.producer = null;
    if (activeProducer) {
      await Promise.resolve(activeProducer.disconnect()).catch(() => undefined);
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
        await this.handleRawMessage({
          topic,
          partition,
          offset: message.offset,
          rawKey,
          rawValue,
        });

        const nextOffset = (BigInt(message.offset) + 1n).toString();
        await consumer.commitOffsets([{ topic, partition, offset: nextOffset }]);
        return;
      } catch (error) {
        if (this.stopping || !isTransientDatabaseError(error)) {
          throw error;
        }
        this.logger.warn(
          `Transient Read DB error while projecting topic=${topic} partition=${partition} offset=${message.offset}; waiting to retry: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        await heartbeat().catch(() => undefined);
        await this.sleepMs(TRANSIENT_RETRY_DELAY_MS, this.shutdownAbort.signal);
      }
    }

    throw new Error('Projector worker shutting down');
  }

  async handleRawMessage(input: {
    topic: string;
    partition: number;
    offset: string;
    rawKey: string | undefined;
    rawValue: string;
  }): Promise<void> {
    if (this.stopping) {
      throw new Error('Projector worker shutting down');
    }

    const parsed = this.parseIncomingEvent(input.rawValue);
    if (parsed.kind === 'poison') {
      this.logger.warn(
        `Routing poison projector message topic=${input.topic} partition=${input.partition} offset=${input.offset} reason=${parsed.reason}`,
      );
      await this.publishDlq({
        sourceTopic: input.topic,
        partition: input.partition,
        offset: input.offset,
        reason: parsed.reason,
        rawKey: input.rawKey,
        rawValue: input.rawValue,
      });
      return;
    }

    await this.handler.execute(parsed.event);
  }

  private parseIncomingEvent(
    rawValue: string,
  ): { kind: 'valid'; event: ConsolidatedProjectionEvent } | { kind: 'poison'; reason: string } {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawValue);
    } catch {
      return { kind: 'poison', reason: 'Malformed JSON payload on projector topic' };
    }

    const parsed = consolidatedProjectionEventSchema.safeParse(decoded);
    if (!parsed.success) {
      return { kind: 'poison', reason: 'Payload failed ConsolidatedProjectionEvent validation' };
    }

    return { kind: 'valid', event: parsed.data };
  }

  private async publishDlq(input: {
    sourceTopic: string;
    partition: number;
    offset: string;
    reason: string;
    rawKey: string | undefined;
    rawValue: string;
  }): Promise<void> {
    if (!this.producer) {
      throw new Error('Cannot publish to projector DLQ: Kafka producer is not connected');
    }

    const dlqEnvelope = projectorDlqEnvelopeSchema.parse({
      schemaVersion: 1,
      failedAtUs: formatUtcMicrosecondIso(new Date(this.now())),
      sourceTopic: input.sourceTopic,
      partition: input.partition,
      offset: input.offset,
      reason: (input.reason.trim() || 'Projection failed').slice(0, 512),
      ...(input.rawKey !== undefined && input.rawKey.length > 0 ? { rawKey: input.rawKey } : {}),
      rawValue: input.rawValue,
    });

    await this.producer.send({
      topic: KAFKA_TOPICS.PROJECTOR_DLQ,
      messages: [
        {
          key: input.rawKey ?? `${input.sourceTopic}:${input.partition}:${input.offset}`,
          value: JSON.stringify(dlqEnvelope),
        },
      ],
    });
  }
}
