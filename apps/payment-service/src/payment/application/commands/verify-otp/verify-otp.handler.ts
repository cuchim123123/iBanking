import {
  VerifyClaimLost,
  type VerifyOperationPort,
  type VerifyIdentity,
} from '../../ports/verify-operation.port';
import type {
  TransactionHandle,
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
  SagaWakeUpPort,
} from '../../ports/payment.ports';
import type {
  OtpFingerprintPort,
  OtpVerificationPort,
  VerificationReply,
} from '../../ports/otp-verification.port';
import type { PaymentOtpTransitionService } from '../shared/payment-otp-transition.service';
import type { AuthorizationResult, VerifyOtpCommand } from './verify-otp.command';

export class VerifyOtpHandler {
  constructor(
    private readonly payments: Pick<PaymentRepositoryPort, 'findById'>,
    private readonly operations: VerifyOperationPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly verification: OtpVerificationPort,
    private readonly fingerprints: OtpFingerprintPort,
    private readonly transitions: PaymentOtpTransitionService,
    private readonly wake: SagaWakeUpPort,
  ) {}

  async execute({ data: input }: VerifyOtpCommand): Promise<AuthorizationResult> {
    const paymentId = input.paymentId.toLowerCase();
    const payerId = input.payerId.toLowerCase();
    const key = input.key.trim();
    const otp = input.otp.trim();
    const fingerprint = this.fingerprints.fingerprint(paymentId, otp);
    const identity = { payerId, paymentId, key, fingerprint };
    const payment = await this.payments.findById(paymentId);
    if (!payment) return { error: 'PAYMENT_NOT_FOUND' };
    const eligibility = payment.otpEligibility(payerId);
    if (eligibility === 'WRONG_PAYER') return { error: 'PAYMENT_NOT_FOUND' };
    const admission = await this.operations.admit(
      identity,
      payment.otpGeneration,
      eligibility === 'ELIGIBLE',
    );
    switch (admission.kind) {
      case 'COMPLETED':
        return admission.response;
      case 'CONFLICT':
        return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      case 'ABSENT':
        return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }
    const { token, generation } = admission;
    let reply: VerificationReply;
    try {
      reply = await this.verification.verifyChallenge({ paymentId, otp, key, generation });
    } catch {
      await this.operations.relinquish(identity, token);
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }
    try {
      const { response, activated } = await this.uow.transaction(async (tx) => {
        const result = await this.resolveReply(identity, reply, tx);
        await this.operations.complete(identity, token, result.response, tx);
        return result;
      });
      if (activated) this.wake.notifyRunnable('general', paymentId);
      return response;
    } catch (error) {
      if (error instanceof VerifyClaimLost) return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
      throw error;
    }
  }

  private async resolveReply(
    { paymentId, payerId }: VerifyIdentity,
    reply: VerificationReply,
    tx: TransactionHandle,
  ): Promise<{ response: AuthorizationResult; activated: boolean }> {
    if (reply.result === 'ALREADY_CONSUMED')
      return { response: { error: 'PAYMENT_ALREADY_FINALIZED' }, activated: false };
    if (reply.result === 'NOT_FOUND' && reply.reissueRequired)
      return { response: { error: 'OTP_REISSUE_REQUIRED' }, activated: false };
    if (reply.result === 'INVALID_CODE')
      return { response: { error: 'OTP_INVALID' }, activated: false };
    const evidence = reply.result === 'NOT_FOUND' ? 'MISSING' : reply.result;
    const decision = await this.transitions.apply(paymentId, payerId, evidence, tx);
    switch (decision) {
      case 'NOT_FOUND':
      case 'WRONG_PAYER':
        return { response: { error: 'PAYMENT_NOT_FOUND' }, activated: false };
      case 'FINALIZED':
        return { response: { error: 'PAYMENT_ALREADY_FINALIZED' }, activated: false };
      case 'REISSUE':
        return { response: { error: 'OTP_REISSUE_REQUIRED' }, activated: false };
      case 'ACTIVATED':
      case 'ALREADY_ACTIVATED':
        return {
          response: { paymentId, status: 'PROCESSING' },
          activated: decision === 'ACTIVATED',
        };
      case 'ALREADY_LOCKED':
        return { response: { error: 'OTP_ATTEMPTS_EXCEEDED' }, activated: false };
      default:
        return { response: { error: decision }, activated: false };
    }
  }
}
