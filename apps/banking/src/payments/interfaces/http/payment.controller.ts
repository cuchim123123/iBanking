import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { studentIdSchema } from '../../../../../../packages/contracts/tuition';
import { InitiatePaymentCommand } from '../../application/commands/initiate-payment/initiate-payment.command';
import { InitiatePaymentHandler } from '../../application/commands/initiate-payment/initiate-payment.handler';
import { VerifyOtpCommand } from '../../application/commands/verify-otp/verify-otp.command';
import { VerifyOtpHandler } from '../../application/commands/verify-otp/verify-otp.handler';
import type { Failure, PaymentError } from '../../application/ports/payment.ports';
import { Authentication } from '../../../customers/infrastructure/authentication';
import { PaymentHistoryHandler } from '../../application/queries/payment-history.handler';
import { PaymentStatusHandler } from '../../application/queries/payment-status.handler';
import { authenticatedPayer } from '../../../customers/interfaces/http/payer';

const initiateSchema = z.strictObject({
  invoiceId: z.uuid(), studentId: studentIdSchema, acceptedTermsVersion: z.string().min(1).max(64),
});
const verificationSchema = z.strictObject({ otp: z.string().regex(/^[0-9]{6}$/) });
const keySchema = z.string().min(1).max(128);
const paymentIdSchema = z.uuid();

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

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid payment request');
  return result.data;
}

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

@Controller('api/v1/payments')
export class PaymentController {
  constructor(
    private readonly initiateHandler: InitiatePaymentHandler,
    private readonly verifyHandler: VerifyOtpHandler,
    private readonly history: PaymentHistoryHandler,
    private readonly statuses: PaymentStatusHandler,
    private readonly auth: Authentication,
  ) {}

  @Post()
  async initiate(
    @Headers('authorization') authorization: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: ResponseHeaders,
  ) {
    const payerId = await authenticatedPayer(this.auth, authorization);
    const { invoiceId, studentId, acceptedTermsVersion } = parse(initiateSchema, body);
    const pending = unwrap(await this.initiateHandler.execute(new InitiatePaymentCommand({
      payerId, key: parse(keySchema, key), invoiceId, studentId, termsVersion: acceptedTermsVersion,
    })));
    response.setHeader('Location', '/api/v1/payments/' + pending.paymentId);
    return pending;
  }

  @Post(':paymentId/verify-otp')
  @HttpCode(202)
  async verify(
    @Headers('authorization') authorization: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: ResponseHeaders,
  ) {
    const payerId = await authenticatedPayer(this.auth, authorization);
    const { otp } = parse(verificationSchema, body);
    const result = unwrap(await this.verifyHandler.execute(new VerifyOtpCommand({
      payerId, key: parse(keySchema, key), paymentId: parse(paymentIdSchema, paymentId), otp,
    })));
    response.setHeader('Location', '/api/v1/payments/' + result.paymentId);
    return result;
  }

  @Get()
  async list(@Headers('authorization') authorization: string | undefined,
    @Query('limit') limit: string | undefined, @Query('cursor') cursor: string | undefined) {
    const payerId = await authenticatedPayer(this.auth, authorization);
    const size = limit === undefined ? 20 : parse(z.coerce.number().int().min(1).max(100), limit);
    let position = null;
    if (cursor !== undefined) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(Buffer.from(parse(z.string().regex(/^[A-Za-z0-9_-]+$/).max(256), cursor), 'base64url').toString());
      } catch {
        throw apiError(400, 'VALIDATION_ERROR', 'Invalid history cursor');
      }
      position = parse(z.strictObject({ postedAt: z.iso.datetime(), paymentId: z.uuid() }), decoded);
    }
    return this.history.execute(payerId, position, size);
  }

  @Get(':paymentId')
  async status(@Headers('authorization') authorization: string | undefined, @Param('paymentId') paymentId: string) {
    const payerId = await authenticatedPayer(this.auth, authorization);
    const result = await this.statuses.execute(payerId, parse(paymentIdSchema, paymentId));
    if (!result) throw apiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return result;
  }
}
