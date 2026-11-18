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
import { LedgerCommandConsumer } from '../../presentation/messaging/ledger-command.consumer';

export interface LedgerKafkaRunnerOptions {
  pool: Pool;
  brokers?: string;
  clientId?: string;
  consumer: LedgerCommandConsumer;
}

@Injectable()
export class LedgerKafkaRunner {
  private readonly logger = new Logger(LedgerKafkaRunner.name);
  private producer: KafkaProducer | null = null;
  private consumer: KafkaConsumer | null = null;
  private outboxRelay: TransactionalOutboxRelay | null = null;
  private running = false;

  constructor(private readonly options: LedgerKafkaRunnerOptions) {}

  async start(): Promise<void> {
    if (this.running || !this.options.brokers) return;
    const brokerList = parseKafkaBrokers(this.options.brokers);
    if (brokerList.length === 0) return;

    this.running = true;
    try {
      const kafka = createKafkaClient({
        clientId: this.options.clientId ?? 'ledger-service',
        brokers: brokerList,
      });

      this.producer = kafka.producer();
      await this.producer.connect();

      this.outboxRelay = new TransactionalOutboxRelay({
        pool: this.options.pool,
        producer: this.producer,
        tableName: 'ledger_outbox_events',
      });
      await this.outboxRelay.start();

      this.consumer = kafka.consumer({
        kafkaJS: {
          groupId: 'ledger-service-commands-v1',
        },
      });
      await this.consumer.connect();
      await this.consumer.subscribe({
        topics: [SAGA_COMMAND_TOPICS.LEDGER_COMMANDS],
      });

      await this.consumer.run({
        eachMessage: async ({ message }) => {
          if (!message.value) return;
          try {
            const envelope = JSON.parse(message.value.toString()) as SagaCommandEnvelope;
            await this.options.consumer.handleCommand(envelope);
          } catch (err) {
            this.logger.error(`Error processing ledger saga command: ${(err as Error).message}`);
          }
        },
      });

      this.logger.log('LedgerKafkaRunner initialized (outbox relay + command consumer)');
    } catch (err) {
      this.logger.warn(`Could not start LedgerKafkaRunner: ${(err as Error).message}`);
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
    this.logger.log('LedgerKafkaRunner stopped');
  }
}
