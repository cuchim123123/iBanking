import type { SagaWorkerPort } from '../../ports/saga-worker.port';
import { createHash, randomUUID } from 'node:crypto';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import { normalizeStudentId } from '@ibanking/contracts/tuition';
import { Payment, PaymentSaga } from '../../../domain';
import {
  type AccountClientPort,
  type ObligationGuardRepositoryPort,
  type OtpRateLimiterPort,
  type PaymentOperationsRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type UniversityClientPort,
  type VerificationClientPort,
} from '../../ports/payment.ports';
import type { Failure, InitiatePaymentCommand, Pending } from './initiate-payment.command';

function isGrpcFailedPrecondition(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 9
  );
}

export class InitiatePaymentHandler {
  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    private readonly sagaRepository: Pick<PaymentSagaRepositoryPort, 'save'> &
      Pick<SagaWorkerPort, 'now'>,
    private readonly operationsRepository: PaymentOperationsRepositoryPort,
    private readonly outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly accountClient: AccountClientPort,
    private readonly verificationClient: VerificationClientPort,
    private readonly universityClient: UniversityClientPort,
    private readonly expectedTermsVersion: string,
    private readonly otpIssuanceLimit: number = 3,
    private readonly otpIssuanceWindowSeconds: number = 300,
    private readonly otpTtlSeconds: number = 300,
    private readonly otpRateLimiter?: OtpRateLimiterPort,
  ) {}

  async execute({ data: input }: InitiatePaymentCommand): Promise<Pending | Failure> {
    const invoiceId = input.invoiceId.trim().toLowerCase();
    const studentId = normalizeStudentId(input.studentId);
    const termsVersion = input.termsVersion.trim();

    const fingerprint = createHash('sha256')
      .update(JSON.stringify([invoiceId, studentId, termsVersion]))
      .digest();

    let resumedPayment: Payment | null = null;
    if (this.operationsRepository.tryBeginOperation) {
      const begun = await this.operationsRepository.tryBeginOperation(
        input.payerId,
        'INITIATE',
        input.key,
        fingerprint,
        15_000,
      );
      if (begun.kind === 'COMPLETED') {
        return begun.response as Pending;
      }
      if (begun.kind === 'CONFLICT') {
        return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      }
      if (begun.kind === 'IN_PROGRESS') {
        if (!begun.paymentId) {
          return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
        }
        resumedPayment = await this.paymentRepository.findById(begun.paymentId);
        if (!resumedPayment) {
          return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
        }
      }
    } else {
      const replay = await this.operationsRepository.findOperation(
        input.payerId,
        'INITIATE',
        input.key,
      );
      if (replay) {
        if (fingerprint.equals(replay.fingerprint)) {
          return replay.response as Pending;
        }
        return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      }
    }

    const abortAcquisition = async (failure: Failure): Promise<Failure> => {
      await this.operationsRepository.releaseInProgressOperation?.(
        input.payerId,
        'INITIATE',
        input.key,
        fingerprint,
      );
      return failure;
    };

    if (resumedPayment) {
      if (resumedPayment.status !== 'PENDING_OTP') {
        return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
      }
      let challenge;
      try {
        challenge = await this.verificationClient.createChallenge({
          payment_id: resumedPayment.id,
          payer_id: input.payerId,
          recipient_email: resumedPayment.recipientEmail,
          amount_vnd: resumedPayment.amountVnd.toString(),
          ttl_seconds: this.otpTtlSeconds,
        });
      } catch (err) {
        if (isGrpcFailedPrecondition(err)) {
          return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
        }
        return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
      }
      return this.finalizeInitiation(
        resumedPayment,
        input.payerId,
        input.key,
        fingerprint,
        challenge.expires_at_iso,
        challenge.generation,
      );
    }

    if (termsVersion !== this.expectedTermsVersion) {
      return abortAcquisition({ error: 'INVALID_TERMS_VERSION' });
    }

    const existingGuard = await this.obligationGuardRepository.findByObligationId(invoiceId);
    if (existingGuard) {
      return abortAcquisition({ error: 'INVOICE_ALREADY_PAID' });
    }

    const obligationRes = await this.universityClient.lookupObligation(invoiceId);
    if (obligationRes.kind === 'unavailable') {
      return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
    }
    if (obligationRes.kind === 'missing') {
      return abortAcquisition({ error: 'INVOICE_NOT_FOUND' });
    }

    const { obligation } = obligationRes;
    const selection = Payment.verifyTuitionSelection(obligation, invoiceId, studentId);
    if (selection !== 'ELIGIBLE') return abortAcquisition({ error: selection });

    let wallet;
    try {
      wallet = await this.accountClient.getWallet(input.payerId);
    } catch {
      return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
    }

    if (!wallet || !wallet.account_id) {
      return abortAcquisition({ error: 'WALLET_NOT_FOUND' });
    }

    if (BigInt(wallet.available_balance_vnd) < BigInt(obligation.amountVnd)) {
      return abortAcquisition({ error: 'INSUFFICIENT_FUNDS' });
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

    const paymentId = uuidv7();
    // Persist the payment and saga before issuing the OTP.
    const payment = await this.uow.transaction(async (client) => {
      const createdAt = await this.sagaRepository.now(client);
      const provisionalOtpExpiresAt = new Date(createdAt.getTime() + this.otpTtlSeconds * 1000);
      const payment = Payment.create({
        createdAt,
        id: paymentId,
        payerId: input.payerId,
        accountId: wallet.account_id,
        obligationId: invoiceId,
        obligationVersion: obligation.version,
        studentId: studentId,
        beneficiaryName: obligation.beneficiaryName,
        amountVnd: BigInt(obligation.amountVnd),
        termsVersion: termsVersion,
        recipientEmail: wallet.customer_email,
        otpExpiresAt: provisionalOtpExpiresAt,
      });

      await this.paymentRepository.save(payment, client);
      await this.paymentRepository.recordOtpIssuance?.(
        {
          id: randomUUID(),
          paymentId,
          payerId: input.payerId,
          generation: 1,
        },
        client,
      );

      const saga = PaymentSaga.create({
        now: createdAt,
        id: paymentId,
        payload: {
          invoiceId,
          studentId,
          termsVersion,
          amountVnd: obligation.amountVnd.toString(),
        },
        initialStep: 'REVALIDATE',
        initialStatus: 'AWAITING_OTP',
      });
      await this.sagaRepository.save(saga, client);
      await this.operationsRepository.bindPaymentId?.(
        input.payerId,
        'INITIATE',
        input.key,
        paymentId,
        client,
      );
      return payment;
    });

    let challenge;
    try {
      challenge = await this.verificationClient.createChallenge({
        payment_id: paymentId,
        payer_id: input.payerId,
        recipient_email: wallet.customer_email,
        amount_vnd: obligation.amountVnd.toString(),
        ttl_seconds: this.otpTtlSeconds,
      });
    } catch (err) {
      if (isGrpcFailedPrecondition(err)) {
        return abortAcquisition({ error: 'PAYMENT_ALREADY_FINALIZED' });
      }
      return abortAcquisition({ error: 'DEPENDENCY_UNAVAILABLE' });
    }

    return this.finalizeInitiation(
      payment,
      input.payerId,
      input.key,
      fingerprint,
      challenge.expires_at_iso,
      challenge.generation,
    );
  }

  private async finalizeInitiation(
    payment: Payment,
    payerId: string,
    key: string,
    fingerprint: Buffer,
    expiresAtIso: string,
    generation?: number,
  ): Promise<Pending> {
    const pending: Pending = {
      paymentId: payment.id,
      status: 'PENDING_OTP',
      amountVnd: payment.amountVnd.toString(),
      recipientEmail: payment.recipientEmail,
      expiresAt: expiresAtIso,
    };

    // TX 2: Record the owner generation and finalize the initiation response.
    await this.uow.transaction(async (client) => {
      if (generation) {
        const current = await this.paymentRepository.findByIdForUpdate(payment.id, client);
        if (current?.status === 'PENDING_OTP') {
          if (current.updateOtpWindow(new Date(expiresAtIso), generation)) {
            await this.paymentRepository.update(current, client);
          }
          pending.expiresAt = current.otpExpiresAt?.toISOString() ?? pending.expiresAt;
          payment = current;
        }
      }
      await this.operationsRepository.saveOperation(
        payerId,
        'INITIATE',
        key,
        fingerprint,
        pending,
        client,
      );

      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.payment.initiated.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payment.payerId,
          payload: {
            paymentId: payment.id,
            payerId: payment.payerId,
            accountId: payment.accountId,
            obligationId: payment.obligationId,
            obligationVersion: payment.obligationVersion,
            ...(payment.studentId ? { mssv: payment.studentId } : {}),
            ...(payment.beneficiaryName ? { studentName: payment.beneficiaryName } : {}),
            amountVnd: payment.amountVnd.toString(),
            recipientEmail: payment.recipientEmail,
            termsVersion: payment.termsVersion,
            otpDeliveryStatus: 'REQUESTED',
            status: 'PENDING_OTP',
            otpExpiresAt: formatUtcMicrosecondIso(new Date(pending.expiresAt)),
            createdAt: formatUtcMicrosecondIso(payment.createdAt),
          },
        },
        client,
      );
    });

    return pending;
  }
}
