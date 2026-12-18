import { createHmac } from 'node:crypto';
import { VerifyChallengeResult } from '@ibanking/contracts';
import type { Payment } from '../../../domain';
import {
  type PaymentOperationsRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type SagaWakeUpPort,
  type VerificationClientPort,
} from '../../ports/payment.ports';
import { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import {
  PaymentOtpTransitionService,
  type OtpTransitionOutcome,
} from '../shared/payment-otp-transition.service';
import type { AuthorizationResult, VerifyOtpCommand } from './verify-otp.command';

const VERIFY_OUTCOME_MAP: Partial<
  Record<
    VerifyChallengeResult,
    { outcome: OtpTransitionOutcome; response: (paymentId: string) => AuthorizationResult }
  >
> = {
  [VerifyChallengeResult.SUCCESS]: {
    outcome: 'VERIFIED',
    response: (paymentId) => ({ paymentId, status: 'PROCESSING' }),
  },
  [VerifyChallengeResult.EXPIRED]: {
    outcome: 'EXPIRED',
    response: () => ({ error: 'OTP_EXPIRED' }),
  },
  [VerifyChallengeResult.LOCKED]: {
    outcome: 'LOCKED',
    response: () => ({ error: 'OTP_ATTEMPTS_EXCEEDED' }),
  },
};

export class VerifyOtpHandler {
  private readonly otpTransitions: PaymentOtpTransitionService;

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    sagaRepository: PaymentSagaRepositoryPort,
    private readonly operationsRepository: PaymentOperationsRepositoryPort,
    outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly verificationClient: VerificationClientPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly otpKey: string,
    private readonly sagaWakeUp?: SagaWakeUpPort,
  ) {
    this.otpTransitions = new PaymentOtpTransitionService(
      paymentRepository,
      sagaRepository,
      outbox,
    );
  }

  async execute({ data: input }: VerifyOtpCommand): Promise<AuthorizationResult> {
    const paymentId = input.paymentId.toLowerCase();
    const key = input.key.trim();
    const otp = input.otp.trim();

    const fingerprint = createHmac('sha256', this.otpKey)
      .update(JSON.stringify(['verify', paymentId, otp]))
      .digest();

    const replay = await this.operationsRepository.findOperation(input.payerId, 'VERIFY', key);
    if (replay) {
      return fingerprint.equals(replay.fingerprint)
        ? (replay.response as AuthorizationResult)
        : { error: 'IDEMPOTENCY_KEY_CONFLICT' };
    }

    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment || payment.payerId !== input.payerId.toLowerCase()) {
      return { error: 'PAYMENT_NOT_FOUND' };
    }

    // On a new Idempotency-Key, any non-PENDING_OTP payment is already past OTP verification (F-20 / B3)
    if (payment.status !== 'PENDING_OTP') {
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    let verificationRes;
    try {
      verificationRes = await this.verificationClient.verifyChallenge({
        payment_id: paymentId,
        otp_code: otp,
        verify_idempotency_key: key,
        ...(payment.otpGeneration && { expected_generation: payment.otpGeneration }),
      });
    } catch {
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }

    const mapped = VERIFY_OUTCOME_MAP[verificationRes.result];
    if (mapped) {
      const response = mapped.response(paymentId);
      const persistState = await this.persistOutcomeAndOperation(
        payment,
        input.payerId,
        key,
        fingerprint,
        mapped.outcome,
        response,
      );
      if (persistState === 'FINALIZED') {
        return { error: 'PAYMENT_ALREADY_FINALIZED' };
      }
      if (persistState === 'APPLIED' && mapped.outcome === 'VERIFIED') {
        if (this.sagaWakeUp) {
          this.sagaWakeUp.notifyRunnable('general', paymentId);
        } else {
          void this.orchestrator.executeStep(paymentId).catch(() => {});
        }
      }
      return response;
    }

    if (verificationRes.result === VerifyChallengeResult.ALREADY_CONSUMED) {
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    if (verificationRes.result === VerifyChallengeResult.NOT_FOUND) {
      // Ephemeral challenge missing in Redis: distinguish true OTP window expiry from Redis restart/loss.
      if (!verificationRes.otp_reissue_required && payment.isOtpWindowExpired()) {
        const expiredResponse: AuthorizationResult = { error: 'OTP_EXPIRED' };
        const persistState = await this.persistOutcomeAndOperation(
          payment,
          input.payerId,
          key,
          fingerprint,
          'EXPIRED',
          expiredResponse,
        );
        if (persistState === 'FINALIZED') {
          return { error: 'PAYMENT_ALREADY_FINALIZED' };
        }
        return expiredResponse;
      }

      // Fail closed while keeping PENDING_OTP intact so the payer can trigger OTP reissuance.
      return { error: 'OTP_REISSUE_REQUIRED' };
    }

    if (verificationRes.result !== VerifyChallengeResult.INVALID_CODE)
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    const invalidFailure: AuthorizationResult = { error: 'OTP_INVALID' };
    await this.uow.transaction(async (client) => {
      await this.operationsRepository.saveOperation(
        input.payerId,
        'VERIFY',
        key,
        fingerprint,
        invalidFailure,
        client,
      );
    });
    return invalidFailure;
  }

  private async persistOutcomeAndOperation(
    fallbackPayment: Payment,
    payerId: string,
    key: string,
    fingerprint: Buffer,
    outcome: OtpTransitionOutcome,
    response: AuthorizationResult,
  ): Promise<'APPLIED' | 'ALREADY_ACTIVATED' | 'FINALIZED'> {
    return this.uow.transaction(async (client) => {
      const lockedPayment =
        (await this.paymentRepository.findByIdForUpdate(fallbackPayment.id, client)) ??
        fallbackPayment;
      const applied = await this.otpTransitions.applyIfPending(lockedPayment, outcome, client);
      if (!applied) {
        const asyncActivatedSameOtp =
          outcome === 'VERIFIED' &&
          (lockedPayment.status === 'PROCESSING' ||
            lockedPayment.status === 'AWAITING_UNIVERSITY' ||
            lockedPayment.status === 'SUCCEEDED');
        if (!asyncActivatedSameOtp) {
          return 'FINALIZED';
        }
        await this.operationsRepository.saveOperation(
          payerId,
          'VERIFY',
          key,
          fingerprint,
          response,
          client,
        );
        return 'ALREADY_ACTIVATED';
      }
      await this.operationsRepository.saveOperation(
        payerId,
        'VERIFY',
        key,
        fingerprint,
        response,
        client,
      );
      return 'APPLIED';
    });
  }
}
