import type {
  AuthorizationResult,
  PaymentAuthorizationContext,
  PaymentAuthorizationUnitOfWork,
} from '../../ports/transactions/payment-authorization.unit-of-work.port';
import type { VerifyOtpCommand } from './verify-otp.command';

export class VerifyOtpHandler {
  constructor(
    private readonly unitOfWork: PaymentAuthorizationUnitOfWork,
    private readonly attemptLimit: number,
  ) {}

  execute(command: VerifyOtpCommand): Promise<AuthorizationResult> {
    return this.unitOfWork.execute(command.data.payerId, async (context) => {
      const replay = await context.findReplay(command);
      if (replay) return replay;
      const result = await this.authorize(command, context);
      await context.saveResult(command, result);
      return result;
    });
  }

  private async authorize(
    command: VerifyOtpCommand,
    context: PaymentAuthorizationContext,
  ): Promise<AuthorizationResult> {
    const loaded = await context.payments.load(command);
    if (!loaded) return { error: 'PAYMENT_NOT_FOUND' };
    const decision = loaded.payment.verifyOtp(
      await context.now(),
      loaded.matches,
      this.attemptLimit,
    );
    if (decision.kind === 'REJECTED') {
      if (decision.changed) await context.payments.save(loaded.payment);
      return { error: decision.error };
    }
    await context.payments.save(loaded.payment);
    await context.enqueueRevalidation(command.data.paymentId);
    return { paymentId: command.data.paymentId, status: 'PROCESSING' };
  }
}
