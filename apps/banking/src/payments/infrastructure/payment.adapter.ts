import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { PrismaService } from '../../database/prisma.service';
import type {
  DeliveryStatus,
  Failure,
  PaymentInitiationPort,
  Pending,
} from '../application/ports/payment.ports';
import type { InitiatePaymentCommand } from '../application/commands/initiate-payment/initiate-payment.command';
import { otpFingerprint } from './otp-fingerprint';
import { Payment } from '../domain/payment';
import { PaymentInitiation } from '../domain/payment-initiation';

type Stored<T> = { fingerprint: Uint8Array | Buffer; response: T };

const conflict: Failure = { error: 'IDEMPOTENCY_KEY_CONFLICT' };

function replay<T>(entry: Stored<T>, fingerprint: Buffer): T | Failure {
  return Buffer.from(entry.fingerprint).equals(fingerprint) ? entry.response : conflict;
}

@Injectable()
export class PaymentAdapter implements PaymentInitiationPort {
  private readonly logger = new Logger(PaymentAdapter.name);
  private readonly prisma: PrismaService;

  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
    @Optional() @Inject(PrismaService) prisma?: PrismaService,
  ) {
    this.prisma = prisma ?? new PrismaService(config);
  }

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
    return entry
      ? replay(entry as unknown as Stored<Pending>, this.initiationFingerprint(input))
      : null;
  }

  async issue(
    input: InitiatePaymentCommand['data'],
    obligation: { amountVnd: string; version: string },
  ) {
    return this.prisma.$transaction(
      async (
        tx,
      ): Promise<
        | Failure
        | {
            pending: Pending;
            mail?: { recipient: string; otp: string };
          }
      > => {
        await tx.$executeRaw`SELECT id FROM customers WHERE id = ${input.payerId}::uuid FOR UPDATE`;
        const fingerprint = this.initiationFingerprint(input);
        const existing = await tx.operation.findUnique({
          where: {
            payerId_operation_key: {
              payerId: input.payerId,
              operation: 'INITIATE',
              key: input.key,
            },
          },
        });
        if (existing) {
          const stored = replay(existing as unknown as Stored<Pending>, fingerprint);
          return 'error' in stored ? stored : { pending: stored };
        }

        const account = await tx.account.findFirst({
          where: { customerId: input.payerId, role: 'PAYER' },
          include: { customer: { select: { email: true } } },
        });
        if (!account || !account.customer) return { error: 'WALLET_NOT_FOUND' };

        const available = (account.postedBalanceVnd - account.reservedVnd).toString();
        if (!PaymentInitiation.canAfford(available, obligation.amountVnd))
          return { error: 'INSUFFICIENT_FUNDS' };

        const windowStart = new Date(Date.now() - this.config.OTP_ISSUANCE_WINDOW_SECONDS * 1000);
        const usageCount = await tx.payment.count({
          where: {
            accountId: account.id,
            createdAt: { gte: windowStart },
          },
        });
        if (PaymentInitiation.issuanceLimitReached(usageCount, this.config.OTP_ISSUANCE_LIMIT))
          return { error: 'RATE_LIMITED' };

        const paymentId = randomUUID();
        const payment = Payment.start(paymentId, { obligationId: input.invoiceId, ...obligation });
        await tx.payment.create({
          data: {
            id: paymentId,
            accountId: account.id,
            obligationId: input.invoiceId,
            obligationVersion: obligation.version,
            amountVnd: BigInt(obligation.amountVnd),
            termsVersion: input.termsVersion,
            recipientEmail: account.customer.email,
            otpDeliveryStatus: 'REQUESTED',
            status: payment.status,
          },
        });

        const challenge = await this.createChallengeTx(tx, paymentId);
        const pending: Pending = {
          paymentId,
          status: 'PENDING_OTP',
          amountVnd: obligation.amountVnd,
          otpExpiresAt: challenge.expiresAt.toISOString(),
          deliveryStatus: 'REQUESTED',
        };
        await tx.operation.create({
          data: {
            payerId: input.payerId,
            operation: 'INITIATE',
            key: input.key,
            fingerprint,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            response: pending as any,
          },
        });
        return { pending, mail: { recipient: account.customer.email, otp: challenge.otp } };
      },
    );
  }

  async recordDelivery(paymentId: string, status: DeliveryStatus): Promise<void> {
    try {
      await this.prisma.payment.updateMany({
        where: { id: paymentId, otpDeliveryStatus: 'REQUESTED' },
        data: { otpDeliveryStatus: status },
      });
    } catch {
      this.logger.warn('Could not persist OTP delivery outcome for payment ' + paymentId);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async createChallengeTx(tx: any, paymentId: string) {
    const collisionLimit = 8;
    for (let attempt = 0; attempt < collisionLimit; attempt++) {
      const otp = randomInt(1_000_000).toString().padStart(6, '0');
      const fingerprint = otpFingerprint(this.config.OTP_HMAC_KEY, 'code', otp);
      await tx.$executeRaw`
        UPDATE otp_challenges SET status = 'EXPIRED'
        WHERE fingerprint = ${fingerprint} AND status = 'ACTIVE' AND expires_at <= clock_timestamp()
      `;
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

export { PaymentAdapter as PaymentStore };
