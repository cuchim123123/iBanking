import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client-banking';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import {
  appendOutboxEvent,
  formatUtcMicrosecondIso,
  prismaOutboxRunner,
} from '../../../../database/outbox-event.writer';
import { PrismaService } from '../../../../database/prisma.service';
import type { InitiatePaymentCommand } from '../../../application/commands/initiate-payment/initiate-payment.command';
import type {
  PayerInitiationState,
  PaymentInitiationContext,
  PaymentInitiationUnitOfWork,
} from '../../../application/ports/transactions/payment-initiation.unit-of-work.port';
import type { Failure, Pending } from '../../../application/shared/payment.types';
import type { Payment } from '../../../domain/payment';
import { sealOtpEnvelope } from '../../messaging/otp-envelope';
import { otpFingerprint } from '../../messaging/otp-fingerprint';
import { parseStoredPending, toPendingJson } from '../mappers/payment-persistence.mapper';

type StoredEntry = { fingerprint: Uint8Array | Buffer; response: unknown };

const conflict: Failure = { error: 'IDEMPOTENCY_KEY_CONFLICT' };

function replayPending(entry: StoredEntry, fingerprint: Buffer): Pending | Failure {
  return Buffer.from(entry.fingerprint).equals(fingerprint)
    ? parseStoredPending(entry.response)
    : conflict;
}

@Injectable()
export class PrismaPaymentInitiationUnitOfWork implements PaymentInitiationUnitOfWork {
  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
    private readonly prisma: PrismaService,
  ) {}

  async findInitiation(input: InitiatePaymentCommand['data']): Promise<Pending | Failure | null> {
    const entry = await this.prisma.operation.findUnique({
      where: {
        payerId_operation_key: {
          payerId: input.payerId,
          operation: 'INITIATE',
          key: input.key,
        },
      },
      select: {
        fingerprint: true,
        response: true,
      },
    });
    return entry ? replayPending(entry, this.initiationFingerprint(input)) : null;
  }

  initiateTransaction<T>(
    input: InitiatePaymentCommand['data'],
    work: (context: PaymentInitiationContext) => Promise<T>,
  ): Promise<T> {
    const fingerprint = this.initiationFingerprint(input);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM customers WHERE id = ${input.payerId}::uuid FOR UPDATE`;

      const context: PaymentInitiationContext = {
        findReplay: async () => {
          const existing = await tx.operation.findUnique({
            where: {
              payerId_operation_key: {
                payerId: input.payerId,
                operation: 'INITIATE',
                key: input.key,
              },
            },
            select: { fingerprint: true, response: true },
          });
          return existing ? replayPending(existing, fingerprint) : null;
        },

        loadPayerState: async (): Promise<PayerInitiationState | null> => {
          const account = await tx.account.findFirst({
            where: { customerId: input.payerId, role: 'PAYER' },
            include: { customer: { select: { email: true } } },
          });
          if (!account || !account.customer) return null;

          const [{ usage_count }] = await tx.$queryRaw<Array<{ usage_count: number }>>`
            SELECT count(*)::int AS usage_count
            FROM payments
            WHERE account_id = ${account.id}::uuid
              AND created_at >= clock_timestamp() - ${this.config.OTP_ISSUANCE_WINDOW_SECONDS} * interval '1 second'
          `;

          return {
            accountId: account.id,
            recipientEmail: account.customer.email,
            availableVnd: (account.postedBalanceVnd - account.reservedVnd).toString(),
            recentIssuanceCount: usage_count,
          };
        },

        persistInitiation: async (
          payment: Payment,
          termsVersion: string,
          recipientEmail: string,
          accountId: string,
          studentName?: string,
        ) => {
          const createdPayment = await tx.payment.create({
            data: {
              id: payment.id,
              accountId,
              obligationId: payment.obligationId,
              obligationVersion: payment.version,
              mssv: payment.studentId ?? null,
              amountVnd: payment.amount.amount,
              termsVersion,
              recipientEmail,
              otpDeliveryStatus: 'REQUESTED',
              status: payment.status,
              version: 1,
            },
          });

          const challenge = await this.createChallengeTx(tx, payment.id);
          const pending: Pending = {
            paymentId: payment.id,
            status: 'PENDING_OTP',
            amountVnd: payment.amountVnd,
            otpExpiresAt: challenge.expiresAt.toISOString(),
            deliveryStatus: 'REQUESTED',
          };

          await tx.operation.create({
            data: {
              payerId: input.payerId,
              operation: 'INITIATE',
              key: input.key,
              fingerprint,
              response: toPendingJson(pending),
            },
          });

          await tx.otpOutbox.create({
            data: {
              id: randomUUID(),
              paymentId: payment.id,
              operation: 'OTP_EMAIL',
              status: 'PENDING',
              encryptedOtp: sealOtpEnvelope(this.config.OTP_HMAC_KEY, payment.id, challenge.otp),
            },
          });

          const runner = prismaOutboxRunner(tx);
          const otpExpiresAtUs = formatUtcMicrosecondIso(challenge.expiresAt);
          const paymentCreatedAtUs = formatUtcMicrosecondIso(createdPayment.createdAt);
          await appendOutboxEvent(runner, {
            eventType: 'banking.payment.initiated.v1',
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: 1,
            payerId: input.payerId,
            buildPayload: () => ({
              paymentId: payment.id,
              payerId: input.payerId,
              accountId,
              obligationId: payment.obligationId,
              obligationVersion: payment.version,
              ...(payment.studentId ? { mssv: payment.studentId } : {}),
              ...(studentName ? { studentName } : {}),
              amountVnd: payment.amountVnd,
              recipientEmail,
              termsVersion,
              otpDeliveryStatus: 'REQUESTED',
              status: 'PENDING_OTP',
              otpExpiresAt: otpExpiresAtUs,
              createdAt: paymentCreatedAtUs,
            }),
          });
          await appendOutboxEvent(runner, {
            eventType: 'banking.email.otp-requested.v1',
            aggregateType: 'EmailJob',
            aggregateId: payment.id,
            aggregateVersion: 1,
            payerId: input.payerId,
            buildPayload: () => ({
              kind: 'OTP_EMAIL',
              paymentId: payment.id,
              payerId: input.payerId,
              recipientEmail,
              expiresAt: otpExpiresAtUs,
            }),
          });

          return { pending, enqueuedOtp: true as const };
        },
      };

      return work(context);
    });
  }

  private async createChallengeTx(tx: Prisma.TransactionClient, paymentId: string) {
    const collisionLimit = 8;
    const runner = prismaOutboxRunner(tx);
    for (let attempt = 0; attempt < collisionLimit; attempt++) {
      const otp = randomInt(1_000_000).toString().padStart(6, '0');
      const fingerprint = otpFingerprint(this.config.OTP_HMAC_KEY, 'code', otp);
      const expired = await tx.$queryRaw<Array<{ payment_id: string }>>`
        WITH target AS (
          SELECT id FROM otp_challenges
          WHERE fingerprint = ${fingerprint} AND status = 'ACTIVE' AND expires_at <= clock_timestamp()
          FOR UPDATE SKIP LOCKED
        )
        UPDATE otp_challenges c SET status = 'EXPIRED'
        FROM target
        WHERE c.id = target.id
        RETURNING c.payment_id::text AS payment_id
      `;
      for (const row of expired) {
        const updatedPayments = await tx.$queryRaw<
          Array<{
            paymentId: string;
            payerId: string | null;
            obligationId: string;
            version: number;
            completedAtUs: string;
          }>
        >`
          UPDATE payments p
          SET status = 'EXPIRED',
              completed_at = COALESCE(p.completed_at, clock_timestamp()),
              version = p.version + 1
          FROM accounts a
          WHERE p.id = ${row.payment_id}::uuid
            AND p.account_id = a.id
            AND p.status = 'PENDING_OTP'
          RETURNING p.id::text AS "paymentId",
                    a.customer_id::text AS "payerId",
                    p.obligation_id::text AS "obligationId",
                    p.version AS "version",
                    to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"
        `;
        await tx.$executeRaw`
          UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = ${row.payment_id}::uuid
        `;
        for (const stale of updatedPayments) {
          if (!stale.payerId) continue;
          const stalePayerId = stale.payerId;
          await appendOutboxEvent(runner, {
            eventType: 'banking.payment.expired.v1',
            aggregateType: 'Payment',
            aggregateId: stale.paymentId,
            aggregateVersion: Number(stale.version),
            payerId: stalePayerId,
            buildPayload: () => ({
              paymentId: stale.paymentId,
              payerId: stalePayerId,
              obligationId: stale.obligationId,
              status: 'EXPIRED',
              completedAt: stale.completedAtUs,
            }),
          });
        }
      }
      const result = await tx.$queryRaw<Array<{ expires_at: Date }>>`
        WITH stamp AS (SELECT clock_timestamp() AS issued_at)
        INSERT INTO otp_challenges (id, payment_id, fingerprint, status, created_at, expires_at)
        SELECT ${randomUUID()}::uuid, ${paymentId}::uuid, ${fingerprint}, 'ACTIVE', issued_at, issued_at + ${this.config.OTP_TTL_SECONDS} * interval '1 second'
        FROM stamp
        ON CONFLICT DO NOTHING RETURNING expires_at
      `;
      if (result.length > 0) return { otp, expiresAt: result[0].expires_at };
    }
    throw new Error('OTP collision retry limit reached');
  }

  private initiationFingerprint(input: InitiatePaymentCommand['data']): Buffer {
    return createHash('sha256')
      .update(JSON.stringify([input.invoiceId, input.studentId, input.termsVersion]))
      .digest();
  }
}
