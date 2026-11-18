import { Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { SAGA_COMMAND_TOPICS, type SagaReplyEnvelope } from '@ibanking/contracts';
import {
  createKafkaClient,
  parseKafkaBrokers,
  TransactionalOutboxRelay,
  type KafkaConsumer,
  type KafkaProducer,
} from '@ibanking/runtime';
import { PaymentSagaReplyConsumer } from '../../presentation/messaging/payment-saga-reply.consumer';

export interface PaymentKafkaRunnerOptions {
  pool: Pool;
  brokers?: string;
  clientId?: string;
  consumer: PaymentSagaReplyConsumer;
}

@Injectable()
export class PaymentKafkaRunner {
  private readonly logger = new Logger(PaymentKafkaRunner.name);
  private producer: KafkaProducer | null = null;
  private consumer: KafkaConsumer | null = null;
  private outboxRelay: TransactionalOutboxRelay | null = null;
  private running = false;

  constructor(private readonly options: PaymentKafkaRunnerOptions) {}

  async start(): Promise<void> {
    if (this.running || !this.options.brokers) return;
    const brokerList = parseKafkaBrokers(this.options.brokers);
    if (brokerList.length === 0) return;

    this.running = true;
    try {
      const kafka = createKafkaClient({
        clientId: this.options.clientId ?? 'payment-service',
        brokers: brokerList,
      });

      this.producer = kafka.producer();
      await this.producer.connect();

      this.outboxRelay = new TransactionalOutboxRelay({
        pool: this.options.pool,
        producer: this.producer,
        tableName: 'payment_outbox_events',
      });
      await this.outboxRelay.start();

      this.consumer = kafka.consumer({
        kafkaJS: {
          groupId: 'payment-service-replies-v1',
        },
      });
      await this.consumer.connect();
      await this.consumer.subscribe({
        topics: [SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES, SAGA_COMMAND_TOPICS.LEDGER_REPLIES],
      });

      await this.consumer.run({
        eachMessage: async ({ message }) => {
          if (!message.value) return;
          try {
            const envelope = JSON.parse(message.value.toString()) as SagaReplyEnvelope;
            await this.options.consumer.handleReply(envelope);
          } catch (err) {
            this.logger.error(`Error processing payment saga reply: ${(err as Error).message}`);
          }
        },
      });

      this.logger.log('PaymentKafkaRunner initialized (outbox relay + saga reply consumer)');
    } catch (err) {
      this.logger.warn(`Could not start PaymentKafkaRunner: ${(err as Error).message}`);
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
    this.logger.log('PaymentKafkaRunner stopped');
  }
}
