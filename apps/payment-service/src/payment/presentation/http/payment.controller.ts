import {
  Body,
  Controller,
  createParamDecorator,
  type ExecutionContext,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  InitiatePaymentCommand,
  type Failure,
  type PaymentError,
} from '../../application/commands/initiate-payment/initiate-payment.command';
import { InitiatePaymentHandler } from '../../application/commands/initiate-payment/initiate-payment.handler';
import { ReissueOtpCommand } from '../../application/commands/reissue-otp/reissue-otp.command';
import { ReissueOtpHandler } from '../../application/commands/reissue-otp/reissue-otp.handler';
import { VerifyOtpCommand } from '../../application/commands/verify-otp/verify-otp.command';
import { VerifyOtpHandler } from '../../application/commands/verify-otp/verify-otp.handler';
import { PaymentStatusHandler } from '../../application/queries/payment-status.handler';
import { CurrentUser } from './current-user.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  idempotencyKeySchema,
  initiatePaymentSchema,
  paymentIdParamSchema,
  verifyOtpSchema,
  type InitiatePaymentDto,
  type VerifyOtpDto,
} from './dto/payment.dto';

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest();
    return request.headers?.['idempotency-key'];
  },
);

const errors: Record<PaymentError, [number, string]> = {
  INVALID_TERMS_VERSION: [400, 'Review the current payment terms'],
  INVOICE_NOT_FOUND: [404, 'Tuition obligation not found'],
  WALLET_NOT_FOUND: [404, 'Wallet not found'],
  INVOICE_ALREADY_PAID: [409, 'Tuition has already been paid'],
  IDEMPOTENCY_KEY_CONFLICT: [409, 'Request key is already in use'],
  INSUFFICIENT_FUNDS: [422, 'Available balance is insufficient'],
  RATE_LIMITED: [429, 'Too many payment requests. Try again later.'],
  DEPENDENCY_UNAVAILABLE: [503, 'Service dependency is temporarily unavailable'],
  PAYMENT_NOT_FOUND: [404, 'Payment not found'],
  PAYMENT_ALREADY_FINALIZED: [409, 'This challenge is no longer awaiting verification'],
  OTP_INVALID: [422, 'The verification code is incorrect'],
  OTP_EXPIRED: [422, 'The verification code has expired'],
  OTP_REISSUE_REQUIRED: [409, 'Verification code is no longer active. Request a new code.'],
  OTP_ATTEMPTS_EXCEEDED: [429, 'Too many attempts. Start a fresh payment.'],
};

function unwrap<T extends object>(result: T | Failure): T {
  if ('error' in result) {
    const code = (result as Failure).error;
    const [status, message] = errors[code];
    throw apiError(status, code, message);
  }
  return result;
}

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

@Controller('api/v1/payments')
@UseGuards(JwtAuthGuard)
export class PaymentController {
  constructor(
    private readonly initiateHandler: InitiatePaymentHandler,
    private readonly reissueHandler: ReissueOtpHandler,
    private readonly verifyHandler: VerifyOtpHandler,
    private readonly statusHandler: PaymentStatusHandler,
  ) {}

  @Post()
  async initiate(
    @CurrentUser() payerId: string,
    @IdempotencyKey(new ZodValidationPipe(idempotencyKeySchema, 'Invalid payment request'))
    key: string,
    @Body(new ZodValidationPipe(initiatePaymentSchema, 'Invalid payment request'))
    body: InitiatePaymentDto,
    @Res({ passthrough: true }) response: ResponseHeaders,
  ) {
    const pending = unwrap(
      await this.initiateHandler.execute(
        new InitiatePaymentCommand({
          payerId,
          key,
          invoiceId: body.invoiceId,
          studentId: body.studentId,
          termsVersion: body.acceptedTermsVersion,
        }),
      ),
    );
    response.setHeader('Location', '/api/v1/payments/' + pending.paymentId);
    return pending;
  }

  @Post(':paymentId/otp/reissue')
  @HttpCode(200)
  async reissueOtp(
    @CurrentUser() payerId: string,
    @IdempotencyKey(new ZodValidationPipe(idempotencyKeySchema, 'Invalid payment request'))
    key: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment request'))
    paymentId: string,
    @Res({ passthrough: true }) response: ResponseHeaders,
  ) {
    const pending = unwrap(
      await this.reissueHandler.execute(
        new ReissueOtpCommand({
          payerId,
          key,
          paymentId,
        }),
      ),
    );
    response.setHeader('Location', '/api/v1/payments/' + pending.paymentId);
    return pending;
  }

  @Post(':paymentId/otp/verify')
  @HttpCode(202)
  async verify(
    @CurrentUser() payerId: string,
    @IdempotencyKey(new ZodValidationPipe(idempotencyKeySchema, 'Invalid payment request'))
    key: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment request'))
    paymentId: string,
    @Body(new ZodValidationPipe(verifyOtpSchema, 'Invalid payment request'))
    body: VerifyOtpDto,
    @Res({ passthrough: true }) response: ResponseHeaders,
  ) {
    const result = unwrap(
      await this.verifyHandler.execute(
        new VerifyOtpCommand({
          payerId,
          key,
          paymentId,
          otp: body.otp,
        }),
      ),
    );
    response.setHeader('Location', '/api/v1/payments/' + result.paymentId);
    return result;
  }

  @Get(':paymentId')
  async status(
    @CurrentUser() payerId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment request'))
    paymentId: string,
  ) {
    const result = await this.statusHandler.execute(payerId, paymentId);
    if (!result) throw apiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return result;
  }
}
