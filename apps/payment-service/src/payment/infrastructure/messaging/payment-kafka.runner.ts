import { Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import {
  KAFKA_TOPICS,
  SAGA_COMMAND_TOPICS,
  sagaReplyEnvelopeSchema,
  verificationEventEnvelopeSchema,
  type ValidatedSagaReplyEnvelope,
  type VerificationEventEnvelope,
} from '@ibanking/contracts';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  OutboxRetentionPruner,
  parseKafkaBrokers,
  TransactionalKafkaConsumer,
  type KafkaProducer,
} from '@ibanking/runtime';
import { PaymentSagaRunner } from '../../application/saga/payment-saga.runner';
import { PaymentSagaReplyConsumer } from './payment-saga-reply.consumer';
import { VerificationEventConsumer } from '../../presentation/messaging/verification-event.consumer';

export interface PaymentKafkaRunnerOptions {
  pool: Pool;
  brokers?: string;
  clientId?: string;
  consumer: PaymentSagaReplyConsumer;
  verificationConsumer?: VerificationEventConsumer;
  sagaRunner?: PaymentSagaRunner;
  outboxRetentionHours?: number;
  outboxPruneIntervalMs?: number;
  outboxPruneBatchSize?: number;
}

@Injectable()
export class PaymentKafkaRunner {
  private readonly logger = new Logger(PaymentKafkaRunner.name);
  private producer: KafkaProducer | null = null;
  private replyConsumer: TransactionalKafkaConsumer<ValidatedSagaReplyEnvelope> | null = null;
  private verificationConsumer: TransactionalKafkaConsumer<VerificationEventEnvelope> | null = null;
  private outboxPruner: OutboxRetentionPruner | null = null;
  private running = false;

  constructor(private readonly options: PaymentKafkaRunnerOptions) {}

  isHealthy(): boolean {
    if (!this.options.brokers) return true;
    const replyOk = this.replyConsumer?.isHealthy() ?? false;
    const verifyOk = this.options.verificationConsumer
      ? (this.verificationConsumer?.isHealthy() ?? false)
      : true;
    return this.running && replyOk && verifyOk;
  }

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

      this.producer = kafka.producer({
        kafkaJS: {
          idempotent: true,
          allowAutoTopicCreation: false,
        },
      });
      await this.producer.connect();

      this.outboxPruner = new OutboxRetentionPruner({
        pool: this.options.pool,
        tableName: 'payment_outbox_events',
        retentionHours: this.options.outboxRetentionHours,
        pruneIntervalMs: this.options.outboxPruneIntervalMs,
        batchSize: this.options.outboxPruneBatchSize,
      });
      this.outboxPruner.start();

      const rawReplyConsumer = kafka.consumer({
        kafkaJS: {
          groupId: 'payment-service-replies-v1',
          allowAutoTopicCreation: false,
          fromBeginning: true,
          autoCommit: false,
          metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
        },
      });

      this.replyConsumer = new TransactionalKafkaConsumer({
        consumer: rawReplyConsumer,
        producer: this.producer,
        topics: [SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES, SAGA_COMMAND_TOPICS.LEDGER_REPLIES],
        dlqTopic: SAGA_COMMAND_TOPICS.SAGA_DLQ,
        schema: sagaReplyEnvelopeSchema,
        loggerName: 'PaymentSagaReplyKafkaConsumer',
        onMessage: async (envelope, source) => {
          await this.options.consumer.handleReply(envelope, source);
        },
      });
      await this.replyConsumer.start();

      if (this.options.verificationConsumer) {
        const rawVerificationConsumer = kafka.consumer({
          kafkaJS: {
            groupId: 'payment-service-verification-events-v1',
            allowAutoTopicCreation: false,
            fromBeginning: true,
            autoCommit: false,
            metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
          },
        });

        this.verificationConsumer = new TransactionalKafkaConsumer({
          consumer: rawVerificationConsumer,
          producer: this.producer,
          topics: [KAFKA_TOPICS.VERIFICATION_EVENTS],
          dlqTopic: SAGA_COMMAND_TOPICS.SAGA_DLQ,
          schema: verificationEventEnvelopeSchema,
          loggerName: 'PaymentVerificationKafkaConsumer',
          onMessage: async (event) => {
            await this.options.verificationConsumer!.handleEvent(event);
          },
        });
        await this.verificationConsumer.start();
      }

      this.logger.log(
        'PaymentKafkaRunner initialized (Debezium CDC outbox pruner + transactional saga reply & verification event consumers)',
      );
    } catch (err) {
      this.running = false;
      this.logger.warn(`Could not start PaymentKafkaRunner: ${(err as Error).message}`);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.outboxPruner) {
      await this.outboxPruner.stop();
      this.outboxPruner = null;
    }
    if (this.verificationConsumer) {
      await this.verificationConsumer.stop();
      this.verificationConsumer = null;
    }
    if (this.replyConsumer) {
      await this.replyConsumer.stop();
      this.replyConsumer = null;
    }
    if (this.producer) {
      await this.producer.disconnect().catch(() => {});
      this.producer = null;
    }
    this.logger.log('PaymentKafkaRunner stopped');
  }
}
