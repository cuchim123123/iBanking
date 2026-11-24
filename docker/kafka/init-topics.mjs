import { KafkaJS } from '@confluentinc/kafka-javascript';
import { z } from 'zod';

const { Kafka, logLevel } = KafkaJS;

const topicsEnvSchema = z.object({
  KAFKA_BROKERS: z.string().trim().min(1),
  KAFKA_CLIENT_ID: z.string().trim().min(1).default('ibanking-kafka-init'),
  KAFKA_REPLICATION_FACTOR: z.coerce.number().int().min(1).default(1),
  KAFKA_TOPIC_PARTITIONS: z.coerce.number().int().min(1).default(6),
  KAFKA_DLQ_PARTITIONS: z.coerce.number().int().min(1).default(3),
});

async function main() {
  const env = topicsEnvSchema.parse(process.env);
  const brokers = env.KAFKA_BROKERS.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const kafka = new Kafka({
    kafkaJS: {
      clientId: env.KAFKA_CLIENT_ID,
      brokers,
      logLevel: logLevel.WARN,
    },
  });
  const admin = kafka.admin();
  await admin.connect();

  try {
    const existing = new Set(await admin.listTopics());
    const desired = [
      {
        topic: 'banking.payment.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.customer.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.account.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.verification.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.settlement.signals.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.requests.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.retry.15s.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.retry.60s.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.dlq.v1',
        partitions: env.KAFKA_DLQ_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '2592000000',
      },
      {
        topic: 'banking.email.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.projector.dlq.v1',
        partitions: env.KAFKA_DLQ_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '2592000000',
      },
      {
        topic: 'banking.saga.dlq.v1',
        partitions: env.KAFKA_DLQ_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '2592000000',
      },
      {
        topic: 'banking.account.commands.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.account.replies.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.ledger.commands.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.ledger.replies.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      // Debezium Connect internal storage topics (compacted)
      {
        topic: 'ibanking.connect.configs',
        partitions: 1,
        cleanupPolicy: 'compact',
      },
      {
        topic: 'ibanking.connect.offsets',
        partitions: 5,
        cleanupPolicy: 'compact',
      },
      {
        topic: 'ibanking.connect.status',
        partitions: 5,
        cleanupPolicy: 'compact',
      },
      // Debezium per-DB heartbeat topics (advance confirmed_flush_lsn on idle logical DBs)
      {
        topic: '__debezium-heartbeat.ibanking-payment',
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: '__debezium-heartbeat.ibanking-account',
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: '__debezium-heartbeat.ibanking-ledger',
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: '__debezium-heartbeat.ibanking-verification',
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: '__debezium-heartbeat.ibanking-notification',
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
    ];

    const missing = desired
      .filter((item) => !existing.has(item.topic))
      .map((item) => ({
        topic: item.topic,
        numPartitions: item.partitions,
        replicationFactor: env.KAFKA_REPLICATION_FACTOR,
        configEntries: [
          { name: 'cleanup.policy', value: item.cleanupPolicy },
          ...(item.retentionMs ? [{ name: 'retention.ms', value: item.retentionMs }] : []),
        ],
      }));

    if (missing.length > 0) {
      await admin.createTopics({
        topics: missing,
      });
      console.log(
        `Created ${missing.length} Kafka topics: ${missing.map((t) => t.topic).join(', ')}`,
      );
    } else {
      console.log('All Kafka topics already exist.');
    }
  } finally {
    await admin.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
