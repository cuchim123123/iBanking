import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  KAFKA_TOPICS,
  studentDomainEventSchema,
  type StudentDomainEvent,
} from '@ibanking/contracts';
import { parseKafkaBrokers, SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import {
  createKafkaClient,
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  KafkaLogLevel,
  type KafkaConsumer,
  type KafkaConsumerConfig,
} from '@ibanking/runtime/kafka';
import { Postgres } from '@ibanking/runtime/postgres';

export interface StudentSnapshotKafkaClientLike {
  consumer(config: KafkaConsumerConfig): KafkaConsumer;
}

export interface StudentSnapshotConsumerOptions {
  readonly createKafka?: (brokers: string[], clientId: string) => StudentSnapshotKafkaClientLike;
}

/**
 * Consumes compacted `student.profile.events.v1` events emitted by `student-db` Debezium CDC
 * and materializes local `student_snapshots` inside `tuition-db` with `student_version` fencing.
 */
@Injectable()
export class StudentSnapshotConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(StudentSnapshotConsumer.name);
  private readonly createKafka: (
    brokers: string[],
    clientId: string,
  ) => StudentSnapshotKafkaClientLike;
  private consumer: KafkaConsumer | null = null;
  private stopping = false;
  private retryTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: TuitionConfig,
    private readonly db: Postgres,
    options: StudentSnapshotConsumerOptions = {},
  ) {
    this.createKafka =
      options.createKafka ??
      ((brokers, clientId) =>
        createKafkaClient({
          clientId,
          brokers,
          logLevel: KafkaLogLevel.WARN,
        }));
  }

  onApplicationBootstrap(): void {
    const brokers = parseKafkaBrokers(this.config.KAFKA_BROKERS);
    if (brokers.length === 0) {
      return;
    }
    void this.connectWithRetry(brokers);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.retryTimer);
    if (this.consumer) {
      await this.consumer.disconnect().catch(() => undefined);
      this.consumer = null;
    }
  }

  async applyStudentEvent(event: StudentDomainEvent): Promise<void> {
    await this.db.read(
      `INSERT INTO student_snapshots (
         mssv,
         full_name,
         faculty,
         enrollment_status,
         student_version,
         updated_at
       )
       VALUES ($1, $2, $3, $4, $5::bigint, $6::timestamptz)
       ON CONFLICT (mssv) DO UPDATE
       SET
         full_name = EXCLUDED.full_name,
         faculty = EXCLUDED.faculty,
         enrollment_status = EXCLUDED.enrollment_status,
         student_version = EXCLUDED.student_version,
         updated_at = EXCLUDED.updated_at
       WHERE EXCLUDED.student_version >= student_snapshots.student_version`,
      [
        event.payload.mssv,
        event.payload.fullName,
        event.payload.faculty,
        event.payload.enrollmentStatus,
        event.payload.studentVersion,
        event.payload.updatedAt,
      ],
    );
  }

  private async connectWithRetry(brokers: string[]): Promise<void> {
    if (this.stopping) return;
    try {
      const kafka = this.createKafka(brokers, `${this.config.KAFKA_CLIENT_ID}-student-snapshot`);
      const consumer = kafka.consumer({
        kafkaJS: {
          groupId: 'tuition-student-snapshot-v1',
          allowAutoTopicCreation: false,
          fromBeginning: true,
          metadataMaxAge: DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
        },
      });
      this.consumer = consumer;
      await consumer.connect();
      await consumer.subscribe({
        topics: [KAFKA_TOPICS.STUDENT_EVENTS],
      });
      await consumer.run({
        eachMessage: async ({ message }) => {
          const rawValue = message.value?.toString('utf8');
          if (!rawValue) return;
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(rawValue);
          } catch {
            this.logger.warn('Ignoring malformed JSON on student.profile.events.v1');
            return;
          }
          const validated = studentDomainEventSchema.safeParse(parsedJson);
          if (!validated.success) {
            this.logger.warn('Ignoring invalid StudentDomainEvent on student.profile.events.v1');
            return;
          }
          await this.applyStudentEvent(validated.data);
        },
      });
      this.logger.log('Tuition StudentSnapshotConsumer connected to student.profile.events.v1');
    } catch (error) {
      if (this.stopping) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Retrying StudentSnapshotConsumer Kafka connection in 2000ms (${reason})`);
      await this.consumer?.disconnect().catch(() => undefined);
      this.consumer = null;
      this.retryTimer = setTimeout(() => {
        void this.connectWithRetry(brokers);
      }, 2_000);
    }
  }
}
