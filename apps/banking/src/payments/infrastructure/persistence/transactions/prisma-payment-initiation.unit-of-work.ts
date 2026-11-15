import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client-banking';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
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
        ) => {
          await tx.payment.create({
            data: {
              id: payment.id,
              accountId,
              obligationId: payment.obligationId,
              obligationVersion: payment.version,
              amountVnd: payment.amount.amount,
              termsVersion,
              recipientEmail,
              otpDeliveryStatus: 'REQUESTED',
              status: payment.status,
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

          return { pending, enqueuedOtp: true as const };
        },
      };

      return work(context);
    });
  }

  private async createChallengeTx(tx: Prisma.TransactionClient, paymentId: string) {
    const collisionLimit = 8;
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
        await tx.$executeRaw`
          UPDATE payments
          SET status = 'EXPIRED', completed_at = COALESCE(completed_at, clock_timestamp())
          WHERE id = ${row.payment_id}::uuid AND status = 'PENDING_OTP'
        `;
        await tx.$executeRaw`
          UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = ${row.payment_id}::uuid
        `;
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
