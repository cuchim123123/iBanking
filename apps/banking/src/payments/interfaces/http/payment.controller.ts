import {
  Body,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
  createParamDecorator,
} from '@nestjs/common';
import { z } from 'zod';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import {
  InitiatePaymentCommand,
  InitiatePaymentHandler,
  VerifyOtpCommand,
  VerifyOtpHandler,
} from '../../application/commands';
import type { Failure, PaymentError } from '../../application/ports/payment.ports';
import { PaymentHistoryHandler } from '../../application/queries/payment-history.handler';
import { PaymentStatusHandler } from '../../application/queries/payment-status.handler';
import { CurrentUser } from '../../../customers/interfaces/http/current-user.decorator';
import { JwtAuthGuard } from '../../../customers/interfaces/http/jwt-auth.guard';

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest();
    return request.headers?.['idempotency-key'];
  },
);

const initiateSchema = z.strictObject({
  invoiceId: z.uuid(),
  studentId: studentIdSchema,
  acceptedTermsVersion: z.string().min(1).max(64),
});
type InitiatePaymentDto = z.infer<typeof initiateSchema>;

const verificationSchema = z.strictObject({ otp: z.string().regex(/^[0-9]{6}$/) });
type VerifyOtpDto = z.infer<typeof verificationSchema>;

const keySchema = z.string().min(1).max(128);
const paymentIdSchema = z.uuid();
const limitSchema = z.coerce.number().int().min(1).max(100);
const cursorPatternSchema = z.string().regex(/^[A-Za-z0-9_-]+$/).max(256);
const positionSchema = z.strictObject({ postedAt: z.iso.datetime(), paymentId: z.uuid() });

function decodeHistoryCursor(cursor: string | undefined) {
  if (cursor === undefined) return null;
  let decoded: unknown;
  try {
    const valid = cursorPatternSchema.parse(cursor);
    decoded = JSON.parse(Buffer.from(valid, 'base64url').toString());
  } catch {
    throw apiError(400, 'VALIDATION_ERROR', 'Invalid history cursor');
  }
  const result = positionSchema.safeParse(decoded);
  if (!result.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid history cursor');
  return result.data;
}

const errors: Record<PaymentError, [number, string]> = {
  INVALID_TERMS_VERSION: [400, 'Review the current payment terms'],
  INVOICE_NOT_FOUND: [404, 'Tuition obligation not found'],
  WALLET_NOT_FOUND: [404, 'Wallet not found'],
  INVOICE_ALREADY_PAID: [409, 'Tuition has already been paid'],
  IDEMPOTENCY_KEY_CONFLICT: [409, 'Request key is already in use'],
  INSUFFICIENT_FUNDS: [422, 'Available balance is insufficient'],
  RATE_LIMITED: [429, 'Too many payment requests. Try again later.'],
  DEPENDENCY_UNAVAILABLE: [503, 'Tuition lookup is temporarily unavailable'],
  PAYMENT_NOT_FOUND: [404, 'Payment not found'],
  PAYMENT_ALREADY_FINALIZED: [409, 'This challenge is no longer awaiting verification'],
  OTP_INVALID: [422, 'The verification code is incorrect'],
  OTP_EXPIRED: [422, 'The verification code has expired'],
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
    private readonly verifyHandler: VerifyOtpHandler,
    private readonly history: PaymentHistoryHandler,
    private readonly statuses: PaymentStatusHandler,
  ) {}

  @Post()
  async initiate(
    @CurrentUser() payerId: string,
    @IdempotencyKey(new ZodValidationPipe(keySchema, 'Invalid payment request'))
    key: string,
    @Body(new ZodValidationPipe(initiateSchema, 'Invalid payment request'))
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

  @Post(':paymentId/verify-otp')
  @HttpCode(202)
  async verify(
    @CurrentUser() payerId: string,
    @IdempotencyKey(new ZodValidationPipe(keySchema, 'Invalid payment request'))
    key: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdSchema, 'Invalid payment request'))
    paymentId: string,
    @Body(new ZodValidationPipe(verificationSchema, 'Invalid payment request'))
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

  @Get()
  async list(
    @CurrentUser() payerId: string,
    @Query('limit') rawLimit: string | undefined,
    @Query('cursor') rawCursor: string | undefined,
  ) {
    const size =
      rawLimit === undefined
        ? 20
        : new ZodValidationPipe(limitSchema, 'Invalid payment request').transform(rawLimit);
    const position = decodeHistoryCursor(rawCursor);
    return this.history.execute(payerId, position, size);
  }

  @Get(':paymentId')
  async status(
    @CurrentUser() payerId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdSchema, 'Invalid payment request'))
    paymentId: string,
  ) {
    const result = await this.statuses.execute(payerId, paymentId);
    if (!result) throw apiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return result;
  }
}
