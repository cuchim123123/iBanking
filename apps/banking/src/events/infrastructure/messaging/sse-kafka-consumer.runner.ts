import { hostname } from 'node:os';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { bankingDomainEventSchema, KAFKA_TOPICS } from '@ibanking/contracts';
import { parseKafkaBrokers, SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  KafkaLogLevel,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
  type KafkaJS,
} from '@ibanking/runtime/kafka';
import type { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';

const SSE_SOURCE_TOPICS = [
  KAFKA_TOPICS.PAYMENT_EVENTS,
  KAFKA_TOPICS.CUSTOMER_EVENTS,
  KAFKA_TOPICS.EMAIL_EVENTS,
] as const;

export interface SseKafkaClientLike {
  consumer(config: KafkaConsumerConfig): KafkaConsumer;
}

export interface SseKafkaConsumerRunnerOptions {
  createKafka?: (brokers: string[], clientId: string) => SseKafkaClientLike;
  retryDelayMs?: number;
  watchdogMs?: number;
  active?: boolean;
  instanceId?: string;
}

/**
 * Per-API-instance Kafka consumer streaming post-commit domain events into local
 * SSE connections. Each Banking replica uses its own consumer group so every
 * HTTP instance receives fan-out without inter-node in-memory coordination.
 */
@Injectable()
export class SseKafkaConsumerRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SseKafkaConsumerRunner.name);
  private readonly active: boolean;
  private readonly retryDelayMs: number;
  private readonly watchdogMs: number;
  private readonly instanceId: string;
  private readonly createKafka: (brokers: string[], clientId: string) => SseKafkaClientLike;

  private consumer: KafkaConsumer | null = null;
  private admin: KafkaJS.Admin | null = null;
  private ready = false;
  private stopping = false;
  private retryTimer: NodeJS.Timeout | undefined;
  private watchdogTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
    private readonly coordinator: SseNotificationCoordinator,
    options: SseKafkaConsumerRunnerOptions = {},
  ) {
    this.active =
      options.active ?? (config.SSE_ENABLED && parseKafkaBrokers(config.KAFKA_BROKERS).length > 0);
    this.retryDelayMs = options.retryDelayMs ?? 2_000;
    this.watchdogMs = options.watchdogMs ?? 3_000;
    this.instanceId = options.instanceId ?? config.BANKING_INSTANCE_ID ?? hostname();
    this.createKafka =
      options.createKafka ??
      ((brokers, clientId) =>
        createKafkaClient({
          clientId,
          brokers,
          logLevel: KafkaLogLevel.WARN,
        }));
  }

  isKafkaStreamReady(): boolean {
    return this.active ? this.ready : false;
  }

  onApplicationBootstrap(): void {
    if (!this.active || this.stopping) {
      return;
    }
    void this.connectWithRetry();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  async start(): Promise<void> {
    if (!this.active || this.stopping) {
      return;
    }
    const brokers = parseKafkaBrokers(this.config.KAFKA_BROKERS);
    if (brokers.length === 0) {
      this.setReady(false);
      return;
    }

    const clientId = `${this.config.KAFKA_CLIENT_ID}-sse-${this.instanceId}`;
    const groupId = `banking-sse-${this.instanceId}-v1`;
    const kafka = this.createKafka(brokers, clientId);
    const consumer = kafka.consumer({
      kafkaJS: {
        groupId,
        allowAutoTopicCreation: false,
        fromBeginning: false,
        metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
      },
    });
    this.consumer = consumer;

    await consumer.connect();
    await consumer.subscribe({
      topics: [...SSE_SOURCE_TOPICS],
    });
    await consumer.run({
      eachMessage: (payload) => this.handleMessage(payload),
    });

    if (typeof consumer.dependentAdmin === 'function') {
      const admin = consumer.dependentAdmin();
      await admin.connect();
      this.admin = admin;
    }

    this.setReady(true);
    this.startWatchdog(consumer);
    this.logger.log({
      event: 'sse_kafka_consumer_ready',
      groupId,
      topics: SSE_SOURCE_TOPICS,
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.watchdogTimer);
    this.setReady(false);
    if (this.admin) {
      await this.admin.disconnect().catch(() => undefined);
      this.admin = null;
    }
    if (this.consumer) {
      await this.consumer.disconnect().catch(() => undefined);
      this.consumer = null;
    }
  }

  async handleMessage({ message }: KafkaEachMessagePayload): Promise<void> {
    const rawValue = message.value?.toString('utf8');
    if (!rawValue) {
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawValue);
    } catch {
      this.logger.warn({ event: 'sse_kafka_invalid_json' });
      return;
    }

    const parsed = bankingDomainEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.logger.warn({
        event: 'sse_kafka_schema_mismatch',
        issues: parsed.error.issues.map((issue) => issue.path.join('.')),
      });
      return;
    }

    await this.coordinator.onCommittedDomainEvent(parsed.data);
  }

  private setReady(nextReady: boolean): void {
    const changed = this.ready !== nextReady;
    this.ready = nextReady;
    if (changed && !this.stopping) {
      void this.coordinator.onKafkaHealthChanged(nextReady);
    }
  }

  private startWatchdog(consumer: KafkaConsumer): void {
    clearInterval(this.watchdogTimer);
    const admin = this.admin;
    const probeBroker = async () => {
      if (admin) {
        await admin.fetchTopicMetadata({
          topics: [KAFKA_TOPICS.PAYMENT_EVENTS],
          timeout: 2_000,
        });
        return;
      }
      if (typeof consumer.clusterId === 'function') {
        await consumer.clusterId({ timeout: 2_000 });
      }
    };
    if (!admin && typeof consumer.clusterId !== 'function') {
      return;
    }
    let probeInFlight = false;
    this.watchdogTimer = setInterval(() => {
      if (this.stopping || this.consumer !== consumer || probeInFlight) {
        if (this.stopping || this.consumer !== consumer) {
          clearInterval(this.watchdogTimer);
        }
        return;
      }
      probeInFlight = true;
      void probeBroker()
        .then(
          () => {
            if (!this.ready && !this.stopping) {
              this.setReady(true);
            }
          },
          (error: unknown) => {
            this.logger.warn({
              event: 'sse_kafka_watchdog_failed',
              message: error instanceof Error ? error.message : String(error),
            });
            this.setReady(false);
          },
        )
        .finally(() => {
          probeInFlight = false;
        });
    }, this.watchdogMs);
    this.watchdogTimer.unref();
  }

  private async connectWithRetry(): Promise<void> {
    if (this.stopping) {
      return;
    }
    try {
      await this.start();
    } catch (error) {
      this.setReady(false);
      this.logger.warn({
        event: 'sse_kafka_connect_retry',
        message: error instanceof Error ? error.message : String(error),
      });
      if (this.admin) {
        await this.admin.disconnect().catch(() => undefined);
        this.admin = null;
      }
      if (this.consumer) {
        await this.consumer.disconnect().catch(() => undefined);
        this.consumer = null;
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping) {
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      void this.connectWithRetry();
    }, this.retryDelayMs);
    this.retryTimer.unref();
  }
}
