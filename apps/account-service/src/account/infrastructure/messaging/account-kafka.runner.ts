import { Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import {
  SAGA_COMMAND_TOPICS,
  sagaCommandEnvelopeSchema,
  type SagaCommandEnvelope,
} from '@ibanking/contracts';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  parseKafkaBrokers,
  TransactionalKafkaConsumer,
  TransactionalOutboxRelay,
  type KafkaProducer,
} from '@ibanking/runtime';
import { AccountCommandConsumer } from '../../presentation/messaging/account-command.consumer';

export interface AccountKafkaRunnerOptions {
  pool: Pool;
  brokers?: string;
  clientId?: string;
  consumer: AccountCommandConsumer;
}

@Injectable()
export class AccountKafkaRunner {
  private readonly logger = new Logger(AccountKafkaRunner.name);
  private producer: KafkaProducer | null = null;
  private transactionalConsumer: TransactionalKafkaConsumer<SagaCommandEnvelope> | null = null;
  private outboxRelay: TransactionalOutboxRelay | null = null;
  private running = false;

  constructor(private readonly options: AccountKafkaRunnerOptions) {}

  isHealthy(): boolean {
    if (!this.options.brokers) return true;
    return this.running && (this.transactionalConsumer?.isHealthy() ?? false);
  }

  async start(): Promise<void> {
    if (this.running || !this.options.brokers) return;
    const brokerList = parseKafkaBrokers(this.options.brokers);
    if (brokerList.length === 0) return;

    this.running = true;
    try {
      const kafka = createKafkaClient({
        clientId: this.options.clientId ?? 'account-service',
        brokers: brokerList,
      });

      this.producer = kafka.producer({
        kafkaJS: {
          idempotent: true,
          allowAutoTopicCreation: false,
        },
      });
      await this.producer.connect();

      this.outboxRelay = new TransactionalOutboxRelay({
        pool: this.options.pool,
        producer: this.producer,
        tableName: 'account_outbox_events',
      });
      await this.outboxRelay.start();

      const rawConsumer = kafka.consumer({
        kafkaJS: {
          groupId: 'account-service-commands-v1',
          allowAutoTopicCreation: false,
          fromBeginning: true,
          autoCommit: false,
          metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
        },
      });

      this.transactionalConsumer = new TransactionalKafkaConsumer({
        consumer: rawConsumer,
        producer: this.producer,
        topics: [SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS],
        dlqTopic: SAGA_COMMAND_TOPICS.SAGA_DLQ,
        schema: sagaCommandEnvelopeSchema,
        loggerName: 'AccountKafkaConsumer',
        onMessage: async (envelope) => {
          await this.options.consumer.handleCommand(envelope);
        },
      });
      await this.transactionalConsumer.start();

      this.logger.log(
        'AccountKafkaRunner initialized (outbox relay + transactional command consumer)',
      );
    } catch (err) {
      this.running = false;
      this.logger.warn(`Could not start AccountKafkaRunner: ${(err as Error).message}`);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.outboxRelay) {
      await this.outboxRelay.stop();
      this.outboxRelay = null;
    }
    if (this.transactionalConsumer) {
      await this.transactionalConsumer.stop();
      this.transactionalConsumer = null;
    }
    if (this.producer) {
      await this.producer.disconnect().catch(() => {});
      this.producer = null;
    }
    this.logger.log('AccountKafkaRunner stopped');
  }
}
