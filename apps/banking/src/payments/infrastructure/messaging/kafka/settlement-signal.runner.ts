import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { KAFKA_TOPICS, settlementSignalEventSchema } from '@ibanking/contracts';
import { parseKafkaBrokers, SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  KafkaLogLevel,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
} from '@ibanking/runtime/kafka';

export interface SettlementSignalKafkaClientLike {
  consumer(config: KafkaConsumerConfig): KafkaConsumer;
}

export interface SettlementWakeupTriggers {
  triggerRevalidate(): void;
  triggerResolve(): void;
}

export interface SettlementSignalRunnerOptions {
  createKafka?: (brokers: string[], clientId: string) => SettlementSignalKafkaClientLike;
  retryDelayMs?: number;
  active?: boolean;
}

/**
 * Subscribes to `banking.settlement.signals.v1` and immediately wakes the
 * `REVALIDATE` / `RESOLVE` `WorkRunner` loops when settlement wake-up events arrive.
 * Durability remains backed by the PostgreSQL `outbox` table + periodic `WORK_SWEEP_MS`.
 */
@Injectable()
export class SettlementSignalRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SettlementSignalRunner.name);
  private readonly active: boolean;
  private readonly retryDelayMs: number;
  private readonly createKafka: (
    brokers: string[],
    clientId: string,
  ) => SettlementSignalKafkaClientLike;

  private consumer: KafkaConsumer | null = null;
  private ready = false;
  private stopping = false;
  private retryTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
    private readonly triggers: SettlementWakeupTriggers,
    options: SettlementSignalRunnerOptions = {},
  ) {
    this.active =
      options.active ??
      (config.SETTLEMENT_TRANSPORT_MODE === 'kafka' &&
        parseKafkaBrokers(config.KAFKA_BROKERS).length > 0);
    this.retryDelayMs = options.retryDelayMs ?? 2_000;
    this.createKafka =
      options.createKafka ??
      ((brokers, clientId) =>
        createKafkaClient({
          clientId,
          brokers,
          logLevel: KafkaLogLevel.WARN,
        }));
  }

  isReady(): boolean {
    return this.active ? this.ready : true;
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
      throw new Error('KAFKA_BROKERS is required when SETTLEMENT_TRANSPORT_MODE is kafka');
    }

    const kafka = this.createKafka(brokers, `${this.config.KAFKA_CLIENT_ID}-settlement-signal`);
    const consumer = kafka.consumer({
      kafkaJS: {
        groupId: 'banking-settlement-signal-v1',
        allowAutoTopicCreation: true,
        fromBeginning: true,
        metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
      },
    });
    this.consumer = consumer;

    await consumer.connect();
    await consumer.subscribe({
      topics: [KAFKA_TOPICS.SETTLEMENT_SIGNALS],
    });
    await consumer.run({
      eachMessage: (payload) => this.handleMessage(payload),
    });

    this.ready = true;
    this.logger.log({
      event: 'settlement_signal_consumer_ready',
      topic: KAFKA_TOPICS.SETTLEMENT_SIGNALS,
      sweepMs: this.config.WORK_SWEEP_MS,
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.ready = false;
    clearTimeout(this.retryTimer);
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
      this.logger.warn({ event: 'settlement_signal_invalid_json' });
      return;
    }

    const parsed = settlementSignalEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.logger.warn({
        event: 'settlement_signal_schema_mismatch',
        issues: parsed.error.issues.map((issue) => issue.path.join('.')),
      });
      return;
    }

    switch (parsed.data.signalType) {
      case 'banking.settlement.revalidate-requested.v1':
        this.triggers.triggerRevalidate();
        return;
      case 'banking.settlement.resolve-requested.v1':
        this.triggers.triggerResolve();
        return;
    }
  }

  private async connectWithRetry(): Promise<void> {
    if (this.stopping) {
      return;
    }
    try {
      await this.start();
    } catch (error) {
      this.ready = false;
      this.logger.warn({
        event: 'settlement_signal_connect_retry',
        message: error instanceof Error ? error.message : String(error),
      });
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
  }
}
