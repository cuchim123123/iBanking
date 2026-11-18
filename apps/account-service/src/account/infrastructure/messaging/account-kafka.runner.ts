import { Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { SAGA_COMMAND_TOPICS, type SagaCommandEnvelope } from '@ibanking/contracts';
import {
  createKafkaClient,
  parseKafkaBrokers,
  TransactionalOutboxRelay,
  type KafkaConsumer,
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
  private consumer: KafkaConsumer | null = null;
  private outboxRelay: TransactionalOutboxRelay | null = null;
  private running = false;

  constructor(private readonly options: AccountKafkaRunnerOptions) {}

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

      this.producer = kafka.producer();
      await this.producer.connect();

      this.outboxRelay = new TransactionalOutboxRelay({
        pool: this.options.pool,
        producer: this.producer,
        tableName: 'account_outbox_events',
      });
      await this.outboxRelay.start();

      this.consumer = kafka.consumer({
        kafkaJS: {
          groupId: 'account-service-commands-v1',
        },
      });
      await this.consumer.connect();
      await this.consumer.subscribe({
        topics: [SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS],
      });

      await this.consumer.run({
        eachMessage: async ({ message }) => {
          if (!message.value) return;
          try {
            const envelope = JSON.parse(message.value.toString()) as SagaCommandEnvelope;
            await this.options.consumer.handleCommand(envelope);
          } catch (err) {
            this.logger.error(`Error processing account saga command: ${(err as Error).message}`);
          }
        },
      });

      this.logger.log('AccountKafkaRunner initialized (outbox relay + command consumer)');
    } catch (err) {
      this.logger.warn(`Could not start AccountKafkaRunner: ${(err as Error).message}`);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.outboxRelay) {
      this.outboxRelay.stop();
      this.outboxRelay = null;
    }
    if (this.consumer) {
      await this.consumer.disconnect().catch(() => {});
      this.consumer = null;
    }
    if (this.producer) {
      await this.producer.disconnect().catch(() => {});
      this.producer = null;
    }
    this.logger.log('AccountKafkaRunner stopped');
  }
}
