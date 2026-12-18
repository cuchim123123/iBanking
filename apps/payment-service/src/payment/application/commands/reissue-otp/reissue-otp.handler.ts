import { createHash, randomUUID } from 'node:crypto';
import { VerificationWindowExpiredError } from '../../ports/payment.ports';
import type {
  OtpRateLimiterPort,
  PaymentOperationsRepositoryPort,
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
  VerificationClientPort,
} from '../../ports/payment.ports';
import type { Failure, Pending } from '../initiate-payment/initiate-payment.command';
import type { ReissueOtpCommand } from './reissue-otp.command';

function isGrpcFailedPrecondition(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 9
  );
}

/**
 * Reissues a disposable OTP challenge in Redis for an open `PENDING_OTP` payment
 * (e.g. following Redis restart/eviction or explicit user resend), subject to
 * durable payment-status fencing and Redis + PG rate limits.
 */
export class ReissueOtpHandler {
  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly operationsRepository: PaymentOperationsRepositoryPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly verificationClient: VerificationClientPort,
    private readonly otpIssuanceLimit: number = 3,
    private readonly otpIssuanceWindowSeconds: number = 300,
    private readonly otpTtlSeconds: number = 300,
    private readonly otpRateLimiter?: OtpRateLimiterPort,
  ) {}

  async execute({ data: input }: ReissueOtpCommand): Promise<Pending | Failure> {
    const paymentId = input.paymentId.trim().toLowerCase();
    const key = input.key.trim();

    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['reissue-otp', paymentId]))
      .digest();

    if (this.operationsRepository.tryBeginOperation) {
      const begun = await this.operationsRepository.tryBeginOperation(
        input.payerId,
        'REISSUE_OTP',
        key,
        fingerprint,
        15_000,
      );
      if (begun.kind === 'COMPLETED') {
        return begun.response as Pending;
      }
      if (begun.kind === 'CONFLICT' || begun.kind === 'IN_PROGRESS') {
        return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      }
    } else {
      const replay = await this.operationsRepository.findOperation(
        input.payerId,
        'REISSUE_OTP',
        key,
      );
      if (replay) {
        return fingerprint.equals(replay.fingerprint)
          ? (replay.response as Pending)
          : { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      }
    }

    const abortAcquisition = async (failure: Failure): Promise<Failure> => {
      await this.operationsRepository.releaseInProgressOperation?.(
        input.payerId,
        'REISSUE_OTP',
        key,
        fingerprint,
      );
      return failure;
    };

    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment || payment.payerId !== input.payerId.toLowerCase()) {
      return abortAcquisition({ error: 'PAYMENT_NOT_FOUND' });
    }

    if (payment.status !== 'PENDING_OTP') {
      return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
    }

    if (this.otpRateLimiter) {
      let allowed: boolean;
      try {
        allowed = await this.otpRateLimiter.consumeIssuanceQuota(
          input.payerId,
          this.otpIssuanceLimit,
          this.otpIssuanceWindowSeconds,
        );
      } catch {
        return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
      }
      if (!allowed) {
        return abortAcquisition({ error: 'RATE_LIMITED' });
      }
    } else {
      const recentIssuanceCount = await this.paymentRepository.countRecentIssuances(
        input.payerId,
        this.otpIssuanceWindowSeconds,
      );
      if (recentIssuanceCount >= this.otpIssuanceLimit) {
        return abortAcquisition({ error: 'RATE_LIMITED' });
      }
    }

    let challenge;
    try {
      const issueFn =
        this.verificationClient.reissueChallenge?.bind(this.verificationClient) ??
        this.verificationClient.createChallenge.bind(this.verificationClient);
      challenge = await issueFn({
        payment_id: payment.id,
        payer_id: payment.payerId,
        recipient_email: payment.recipientEmail,
        amount_vnd: payment.amountVnd.toString(),
        ttl_seconds: this.otpTtlSeconds,
        request_key: key,
        current_window_expires_at_iso: payment.otpExpiresAt?.toISOString(),
      });
    } catch (err) {
      if (err instanceof VerificationWindowExpiredError) {
        return abortAcquisition({ error: 'OTP_EXPIRED' });
      }
      if (isGrpcFailedPrecondition(err)) {
        return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
      }
      return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
    }

    const pending: Pending = {
      paymentId: payment.id,
      status: 'PENDING_OTP',
      amountVnd: payment.amountVnd.toString(),
      recipientEmail: payment.recipientEmail,
      expiresAt: challenge.expires_at_iso,
    };

    const applied = await this.uow.transaction(async (client) => {
      const lockedPayment =
        (await this.paymentRepository.findByIdForUpdate(payment.id, client)) ?? payment;
      if (lockedPayment.status !== 'PENDING_OTP') {
        return false;
      }

      if (lockedPayment.updateOtpWindow(new Date(challenge.expires_at_iso), challenge.generation)) {
        await this.paymentRepository.update(lockedPayment, client);
      }
      pending.expiresAt = lockedPayment.otpExpiresAt?.toISOString() ?? pending.expiresAt;
      await this.paymentRepository.recordOtpIssuance?.(
        {
          id: challenge.challenge_id || randomUUID(),
          paymentId: lockedPayment.id,
          payerId: lockedPayment.payerId,
          generation: challenge.generation ?? 2,
        },
        client,
      );
      await this.operationsRepository.saveOperation(
        input.payerId,
        'REISSUE_OTP',
        key,
        fingerprint,
        pending,
        client,
      );
      return true;
    });

    if (!applied) {
      return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
    }

    return pending;
  }
}
