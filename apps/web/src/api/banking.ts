import { PAYMENT_TERMS_VERSION } from '@ibanking/contracts/payment-terms';
import { z } from 'zod';

const amount = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);

export class BankingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'BankingApiError';
  }
}

export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof BankingApiError && error.status === 401;
}

export function shouldRefreshStatusOnVerifyError(error: unknown): boolean {
  return (
    error instanceof BankingApiError &&
    (error.code === 'OTP_ATTEMPTS_EXCEEDED' ||
      error.code === 'OTP_EXPIRED' ||
      error.code === 'PAYMENT_ALREADY_FINALIZED')
  );
}

export function normalizeStudentId(studentId: string): string {
  const trimmed = studentId.trim();
  if (!trimmed || trimmed.length > 64) {
    throw new Error('Enter a valid student ID.');
  }
  return trimmed;
}

export const profileSchema = z.object({
  fullName: z.string(),
  phone: z.string(),
  email: z.email(),
});
export const balanceSchema = z.object({
  postedBalanceVnd: amount,
  availableBalanceVnd: amount,
});
export const tuitionSchema = z.object({
  student: z.object({ studentId: z.string(), fullName: z.string() }),
  invoice: z.object({ invoiceId: z.uuid(), amountVnd: amount, status: z.enum(['UNPAID', 'PAID']) }),
});
const tokenSchema = z.object({ accessToken: z.string().min(1) });
export const errorSchema = z.object({
  error: z.object({
    code: z.string().optional(),
    message: z.string(),
  }),
});

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, { ...options, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new Error('Could not reach Banking. Please try again.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const result = errorSchema.safeParse(body);
    throw new BankingApiError(
      result.success ? result.data.error.message : 'Banking is temporarily unavailable.',
      response.status,
      result.success ? result.data.error.code : undefined,
    );
  }
  const result = schema.safeParse(body);
  if (!result.success) throw new Error('Banking returned an unexpected response.');
  return result.data;
}

export function login(username: string, password: string) {
  return request('/auth/login', tokenSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

export function getAccount(token: string) {
  const options = { headers: { authorization: `Bearer ${token}` } };
  return Promise.all([
    request('/me', profileSchema, options),
    request('/wallet', balanceSchema, options),
  ]);
}

export function getWallet(token: string) {
  return request('/wallet', balanceSchema, {
    headers: { authorization: `Bearer ${token}` },
  });
}

export function lookupTuition(token: string, studentId: string) {
  const normalized = normalizeStudentId(studentId);
  return request(`/students/${encodeURIComponent(normalized)}/tuition`, tuitionSchema, {
    headers: { authorization: `Bearer ${token}` },
  });
}

const pendingSchema = z.object({
  paymentId: z.uuid(),
  status: z.literal('PENDING_OTP'),
  otpExpiresAt: z.iso.datetime(),
});
const authorizationSchema = z.object({ paymentId: z.uuid(), status: z.literal('PROCESSING') });
export const paymentSchema = z.object({
  status: z.enum(['PENDING_OTP', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED']),
  deliveryStatus: z.enum(['REQUESTED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN']),
  failureCode: z.string().optional(),
  otpExpiresAt: z.iso.datetime().optional(),
  completedAt: z.iso.datetime().optional(),
});
const historySchema = z.object({
  items: z.array(
    z.object({
      paymentId: z.uuid(),
      invoiceId: z.uuid(),
      amountVnd: amount,
      postedAt: z.iso.datetime(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export function paymentHistory(token: string, cursor?: string) {
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : '';
  return request('/payments' + query, historySchema, {
    headers: { authorization: 'Bearer ' + token },
  });
}

function paymentCommand(token: string, key: string, body: object): RequestInit {
  return {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'idempotency-key': key,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  };
}

export function initiatePayment(token: string, invoiceId: string, studentId: string, key: string) {
  return request(
    '/payments',
    pendingSchema,
    paymentCommand(token, key, {
      invoiceId,
      studentId,
      acceptedTermsVersion: PAYMENT_TERMS_VERSION,
    }),
  );
}

export function verifyOtp(token: string, paymentId: string, otp: string, key: string) {
  return request(
    '/payments/' + paymentId + '/verify-otp',
    authorizationSchema,
    paymentCommand(token, key, { otp }),
  );
}

export function paymentStatus(token: string, paymentId: string) {
  return request('/payments/' + paymentId, paymentSchema, {
    headers: { authorization: `Bearer ${token}` },
  });
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : 'Please try again.';
}
