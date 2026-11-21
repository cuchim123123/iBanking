import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { KAFKA_TOPICS } from '@ibanking/contracts';
import { parseKafkaBrokers, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  KafkaLogLevel,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
} from '@ibanking/runtime/kafka';
import type { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';

const SSE_SOURCE_TOPICS = [
  KAFKA_TOPICS.PAYMENT_EVENTS,
  KAFKA_TOPICS.CUSTOMER_EVENTS,
  KAFKA_TOPICS.ACCOUNT_EVENTS,
  KAFKA_TOPICS.EMAIL_EVENTS,
] as const;

export interface SseKafkaClientLike {
  consumer(options: KafkaConsumerConfig): KafkaConsumer;
}

export interface SseKafkaConsumerRunnerDependencies {
  readonly createKafka?: (options: { clientId: string; brokers: string[] }) => SseKafkaClientLike;
}

@Injectable()
export class SseKafkaConsumerRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SseKafkaConsumerRunner.name);
  private readonly createKafka: (options: {
    clientId: string;
    brokers: string[];
  }) => SseKafkaClientLike;

  private consumer: KafkaConsumer | null = null;
  private stopping = false;
  private bootstrapped = false;

  constructor(
    private readonly config: HistoryProjectionConfig,
    private readonly coordinator: SseNotificationCoordinator,
    deps: SseKafkaConsumerRunnerDependencies = {},
  ) {
    this.createKafka =
      deps.createKafka ??
      ((options) => createKafkaClient({ ...options, logLevel: KafkaLogLevel.ERROR }));
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.bootstrapped) {
      return;
    }
    this.bootstrapped = true;

    if (!this.config.SSE_ENABLED) {
      return;
    }

    const brokers = parseKafkaBrokers(this.config.KAFKA_BROKERS);
    if (brokers.length === 0) {
      await this.coordinator.onKafkaHealthChanged(false);
      return;
    }

    const kafka = this.createKafka({
      clientId: `${this.config.KAFKA_CLIENT_ID}-sse`,
      brokers,
    });

    const instanceId = randomUUID();
    const consumer = kafka.consumer({
      kafkaJS: {
        groupId: `banking-sse-${instanceId}-v1`,
        sessionTimeout: 30_000,
        heartbeatInterval: 3_000,
        allowAutoTopicCreation: false,
        fromBeginning: false, // Live events only
        autoCommit: true,
        metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
      },
    });

    try {
      await consumer.connect();
      await consumer.subscribe({ topics: [...SSE_SOURCE_TOPICS] });
      this.consumer = consumer;

      await consumer.run({
        eachMessage: async (payload) => {
          await this.processMessage(payload);
        },
      });

      await this.coordinator.onKafkaHealthChanged(true);
    } catch (error) {
      this.logger.warn(
        `Failed to start SSE Kafka consumer; running in fallback mode: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.coordinator.onKafkaHealthChanged(false);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    const active = this.consumer;
    this.consumer = null;
    if (active) {
      await active.disconnect().catch(() => undefined);
    }
    await this.coordinator.onKafkaHealthChanged(false);
  }

  private async processMessage({ message }: KafkaEachMessagePayload): Promise<void> {
    if (this.stopping) return;
    const rawValue = message.value ? message.value.toString('utf8') : '';
    if (!rawValue) return;

    try {
      const decoded = JSON.parse(rawValue) as Record<string, unknown> & { payerId?: string };
      if (decoded && typeof decoded === 'object' && decoded.payerId) {
        await this.coordinator.onCommittedDomainEvent(
          decoded as Record<string, unknown> & { payerId: string },
        );
      }
    } catch {
      // Ignore non-JSON messages on SSE listener
    }
  }
}
