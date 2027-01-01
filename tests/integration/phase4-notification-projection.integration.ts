import type { EmailRequestEvent } from '@ibanking/contracts';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient as NotificationPrismaClient } from '@prisma/client-notification';
import { KAFKA_TOPICS, SAGA_COMMAND_TOPICS } from '@ibanking/contracts';
import { OutboxRetentionPruner, runPoolTransaction, runSqlMigrations } from '@ibanking/runtime';
import { ProcessEmailJobHandler } from '../../apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.handler';
import { PostgresNotificationUnitOfWork } from '../../apps/notification-service/src/notification/infrastructure/persistence/postgres-notification.unit-of-work';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentStatusDao } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-status.dao';
import { Payment } from '../../apps/payment-service/src/payment/domain';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);

const NOTIFICATION_DB_URL = `postgresql://notification_user:notification_password@${PG_HOST}:${PG_PORT}/notification_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;

describe('Phase 4 Real PostgreSQL Notification Outbox & Watermark Suite (WS-8 & WS-9)', () => {
  let notificationPool: Pool;
  let paymentPool: Pool;
  let notificationPrisma: NotificationPrismaClient;

  beforeAll(async () => {
    notificationPool = new Pool({ connectionString: NOTIFICATION_DB_URL, max: 10 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 10 });

    await Promise.all([
      runSqlMigrations(
        notificationPool,
        'apps/notification-service/src/notification/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ]);

    notificationPrisma = new NotificationPrismaClient({
      datasources: { db: { url: NOTIFICATION_DB_URL } },
    });
    await notificationPrisma.$connect();
  });

  afterAll(async () => {
    await Promise.allSettled([
      notificationPrisma?.$disconnect(),
      notificationPool?.end(),
      paymentPool?.end(),
    ]);
  });

  it('WS-8 (F-15/F4): ProcessEmailJobHandler releases PG transactions before external I/O and emits banking.email.delivery-recorded.v1 via notification_outbox_events', async () => {
    const uow = new PostgresNotificationUnitOfWork(notificationPool, {
      EMAIL_RETRY_15S_MS: 15_000,
      EMAIL_RETRY_60S_MS: 60_000,
    });
    const paymentId = randomUUID();
    const payerId = randomUUID();

    let statusDuringSmtp: string | null = null;
    const mockMail = {
      sendOtp: vi.fn(async () => {
        const rec = await notificationPrisma.emailDeliveryRecord.findUnique({
          where: { dedupeKey: `OTP_EMAIL:${paymentId}` },
        });
        // Row was already committed in TX 1 as IN_PROGRESS before SMTP send!
        statusDuringSmtp = rec?.status ?? null;
        return 'ACCEPTED_BY_SMTP' as const;
      }),
      sendReceipt: vi.fn(),
    };
    const mockVerification = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'READY',
        otpCode: '482910',
        recipientEmail: 'otp-phase4@example.com',
      }),
    };

    const handler = new ProcessEmailJobHandler(uow, mockMail, mockVerification);
    const outcome = await handler.execute({
      attempt: 1,
      maxAttempts: 3,
      event: {
        eventId: randomUUID(),
        schemaVersion: 1,
        aggregateType: 'EmailJob',
        aggregateId: paymentId,
        aggregateVersion: 1,
        payerId,
        payerSeq: '0',
        occurredAtUs: '2026-11-22T00:00:00.000000Z',
        eventType: 'banking.email.otp-requested.v1',
        payload: {
          kind: 'OTP_EMAIL',
          paymentId,
          payerId,
          recipientEmail: 'otp-phase4@example.com',
          expiresAt: '2026-11-22T00:05:00.000000Z',
        },
      },
    });

    expect(outcome).toEqual({ outcome: 'SENT' });
    expect(statusDuringSmtp).toBe('IN_PROGRESS');

    const finalRecord = await notificationPrisma.emailDeliveryRecord.findUniqueOrThrow({
      where: { dedupeKey: `OTP_EMAIL:${paymentId}` },
    });
    expect(finalRecord.status).toBe('ACCEPTED_BY_SMTP');

    const outboxEvent = await notificationPrisma.notificationOutboxEvent.findFirst({
      where: {
        partitionKey: payerId,
        eventType: 'banking.email.delivery-recorded.v1',
      },
    });
    expect(outboxEvent).not.toBeNull();
  });

  it('fences a stale SMTP completion and commits one durable retry and DLQ across replays', async () => {
    const uow = new PostgresNotificationUnitOfWork(notificationPool, {
      EMAIL_RETRY_15S_MS: 15_000,
      EMAIL_RETRY_60S_MS: 60_000,
    });
    const paymentId = randomUUID();
    const payerId = randomUUID();
    const event: EmailRequestEvent = {
      eventId: randomUUID(),
      schemaVersion: 1,
      aggregateType: 'EmailJob',
      aggregateId: paymentId,
      aggregateVersion: 1,
      payerId,
      payerSeq: '0',
      occurredAtUs: '2026-12-17T00:00:00.000000Z',
      eventType: 'banking.email.receipt-requested.v1',
      payload: {
        kind: 'RECEIPT_EMAIL',
        paymentId,
        payerId,
        amountVnd: '9000',
        recipientEmail: 'fixture@example.test',
        completedAt: '2026-12-17T00:00:00.000000Z',
      },
    };
    let smtpStarted!: () => void;
    let completeStale!: () => void;
    const started = new Promise<void>((resolve) => {
      smtpStarted = resolve;
    });
    const delayed = new Promise<void>((resolve) => {
      completeStale = resolve;
    });
    const stalled = new ProcessEmailJobHandler(
      uow,
      {
        sendOtp: vi.fn(),
        sendReceipt: async () => {
          smtpStarted();
          await delayed;
          return 'ACCEPTED_BY_SMTP';
        },
      },
      { claimOtpDelivery: vi.fn() },
    );
    const retry = new ProcessEmailJobHandler(
      uow,
      {
        sendOtp: vi.fn(),
        sendReceipt: async () => 'UNKNOWN',
      },
      { claimOtpDelivery: vi.fn() },
    );
    const input = { event, attempt: 1, maxAttempts: 2 };
    const running = stalled.execute(input);
    try {
      await Promise.race([
        started,
        running.then(() => {
          throw new Error('Expected SMTP to start');
        }),
      ]);
      await expect(retry.execute(input)).resolves.toEqual({ outcome: 'BUSY' });
      await notificationPool.query(
        "UPDATE email_deliveries SET lease_until=clock_timestamp() - interval '1 second' WHERE payment_id=$1",
        [paymentId],
      );
      await expect(retry.execute(input)).resolves.toMatchObject({ outcome: 'RETRY' });
    } finally {
      completeStale();
    }
    await expect(running).resolves.toEqual({ outcome: 'BUSY' });
    await expect(retry.execute(input)).resolves.toEqual({ outcome: 'ALREADY_HANDLED' });
    await expect(retry.execute({ ...input, attempt: 2 })).resolves.toMatchObject({
      outcome: 'DLQ',
    });
    await expect(retry.execute({ ...input, attempt: 2 })).resolves.toEqual({
      outcome: 'ALREADY_HANDLED',
    });

    const delivery = await notificationPool.query(
      'SELECT status, attempts, job_attempt, lease_until FROM email_deliveries WHERE payment_id=$1',
      [paymentId],
    );
    expect(delivery.rows).toEqual([
      { status: 'DLQ', attempts: 3, job_attempt: 2, lease_until: null },
    ]);
    const outbox = await notificationPool.query(
      'SELECT topic, payload FROM notification_outbox_events WHERE partition_key=$1 ORDER BY occurred_at',
      [payerId],
    );
    expect(outbox.rows.map((row) => row.topic)).toEqual([
      KAFKA_TOPICS.EMAIL_EVENTS,
      KAFKA_TOPICS.EMAIL_RETRY_15S,
      KAFKA_TOPICS.EMAIL_EVENTS,
      KAFKA_TOPICS.EMAIL_DLQ,
    ]);
    expect(outbox.rows[1].payload).toMatchObject({ attempt: 2, originalEvent: event });
    expect(outbox.rows[3].payload.rawValue).toContain('***@redacted');
    expect(outbox.rows[3].payload.rawValue).not.toContain('fixture@example.test');

    await notificationPool.query(
      "UPDATE notification_outbox_events SET occurred_at=clock_timestamp() - interval '49 hours' WHERE partition_key=$1",
      [payerId],
    );
    const pruner = new OutboxRetentionPruner({
      pool: notificationPool,
      tableName: 'notification_outbox_events',
      retainEventTypes: [
        KAFKA_TOPICS.EMAIL_RETRY_15S,
        KAFKA_TOPICS.EMAIL_RETRY_60S,
        KAFKA_TOPICS.EMAIL_DLQ,
      ],
    });
    expect(await pruner.pruneOnce()).toBe(2);
    const retained = await notificationPool.query<{ topic: string }>(
      'SELECT topic FROM notification_outbox_events WHERE partition_key=$1 ORDER BY topic',
      [payerId],
    );
    expect(retained.rows.map(({ topic }) => topic)).toEqual(
      [KAFKA_TOPICS.EMAIL_RETRY_15S, KAFKA_TOPICS.EMAIL_DLQ].sort(),
    );
  });

  it('WS-9 (F-13/F1): increments payer_watermarks strictly for banking.payment.* events and maps PostgresPaymentStatusDao fields', async () => {
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const statusDao = new PostgresPaymentStatusDao(paymentPool);

    const payerId = randomUUID();
    const paymentId = randomUUID();

    await runPoolTransaction(paymentPool, async (client) => {
      const payment = Payment.create({
        createdAt: new Date(),
        id: paymentId,
        payerId,
        accountId: randomUUID(),
        studentId: 'SV-901',
        obligationId: randomUUID(),
        obligationVersion: 'v1',
        amountVnd: 1_200_000n,
        termsVersion: '2026-v1',
        recipientEmail: 'wm@example.com',
      });
      await paymentRepo.save(payment, client);

      // 1. Payment event -> increments payer_watermarks to 1
      await outboxRepo.append(
        {
          aggregateType: 'Payment',
          aggregateId: paymentId,
          aggregateVersion: 1,
          payerId,
          eventType: 'banking.payment.initiated.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payerId,
          payload: { paymentId },
        },
        client,
      );

      // 2. Email request -> must NOT increment payer_watermarks
      await outboxRepo.append(
        {
          aggregateType: 'Payment',
          aggregateId: paymentId,
          aggregateVersion: 1,
          payerId,
          eventType: 'banking.email.receipt-requested.v1',
          topic: KAFKA_TOPICS.EMAIL_REQUESTS,
          partitionKey: payerId,
          payload: { paymentId },
        },
        client,
      );

      // 3. Saga command -> must NOT increment payer_watermarks
      await outboxRepo.append(
        {
          aggregateType: 'PaymentSaga',
          aggregateId: paymentId,
          aggregateVersion: 1,
          payerId,
          eventType: 'account.command.reserve-funds.v1',
          topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
          partitionKey: payerId,
          payload: { commandId: randomUUID() },
        },
        client,
      );

      // 4. Second payment event -> increments payer_watermarks to 2 (strictly contiguous!)
      await outboxRepo.append(
        {
          aggregateType: 'Payment',
          aggregateId: paymentId,
          aggregateVersion: 2,
          payerId,
          eventType: 'banking.payment.captured.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payerId,
          payload: { paymentId },
        },
        client,
      );
    });

    const wmRes = await paymentPool.query<{ last_seq: string }>(
      'SELECT last_seq::text FROM payer_watermarks WHERE payer_id = $1',
      [payerId],
    );
    expect(wmRes.rows[0]?.last_seq).toBe('2');

    const statusView = await statusDao.findStatus(payerId, paymentId);
    expect(statusView).toMatchObject({ deliveryStatus: 'REQUESTED', amountVnd: '1200000' });
  });
});
