import {
  consolidatedHistoryEntrySchema,
  type ConsolidatedHistoryEntry,
} from '@ibanking/contracts/events';
import { PAYMENT_TERMS_VERSION } from '@ibanking/contracts/payment-terms';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import {
  nonNegativeVndAmountSchema,
  positiveVndAmountSchema,
} from '@ibanking/contracts/vnd-amount';
import { z } from 'zod';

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

export function isOtpReissueRequiredError(error: unknown): boolean {
  return error instanceof BankingApiError && error.code === 'OTP_REISSUE_REQUIRED';
}

export function normalizeStudentId(studentId: string): string {
  const parsed = studentIdSchema.safeParse(studentId);
  if (!parsed.success) {
    throw new Error('Enter a valid student ID.');
  }
  return parsed.data;
}

export const profileSchema = z.object({
  fullName: z.string(),
  phone: z.string(),
  email: z.email(),
});
export const balanceSchema = z.object({
  postedBalanceVnd: nonNegativeVndAmountSchema,
  availableBalanceVnd: nonNegativeVndAmountSchema,
});
const lookupPaymentStatusSchema = z
  .enum(['PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED', 'FAILED', 'EXPIRED'])
  .nullable()
  .optional()
  .transform((value): 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | null => {
    if (!value) return null;
    return value === 'AWAITING_UNIVERSITY' ? 'PROCESSING' : value;
  });

const nestedTuitionSchema = z
  .object({
    student: z.object({ studentId: studentIdSchema, fullName: z.string().trim().min(1) }),
    invoice: z.object({
      invoiceId: z.uuid(),
      amountVnd: positiveVndAmountSchema,
      status: z.enum(['UNPAID', 'PAID']),
    }),
    paymentStatus: lookupPaymentStatusSchema,
  })
  .transform((raw) => ({
    student: raw.student,
    invoice: raw.invoice,
    paymentStatus: raw.paymentStatus ?? null,
  }));
const flatTuitionSchema = z
  .object({
    studentId: studentIdSchema,
    fullName: z.string().trim().min(1),
    obligationId: z.uuid(),
    amountVnd: positiveVndAmountSchema,
    status: z.enum(['OPEN', 'UNPAID', 'PAID']),
    paymentStatus: lookupPaymentStatusSchema,
  })
  .transform((raw) => ({
    student: { studentId: raw.studentId, fullName: raw.fullName },
    invoice: {
      invoiceId: raw.obligationId,
      amountVnd: raw.amountVnd,
      status: (raw.status === 'PAID' ? 'PAID' : 'UNPAID') as 'UNPAID' | 'PAID',
    },
    paymentStatus: raw.paymentStatus ?? null,
  }));
export const tuitionSchema = z.union([nestedTuitionSchema, flatTuitionSchema]);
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

const pendingSchema = z
  .object({
    paymentId: z.uuid(),
    status: z.literal('PENDING_OTP'),
    otpExpiresAt: z.iso.datetime().optional(),
    expiresAt: z.iso.datetime().optional(),
  })
  .refine((d) => Boolean(d.otpExpiresAt ?? d.expiresAt), {
    message: 'Missing OTP expiration timestamp',
  })
  .transform((d) => ({
    paymentId: d.paymentId,
    status: d.status,
    otpExpiresAt: (d.otpExpiresAt ?? d.expiresAt)!,
  }));
const authorizationSchema = z.object({ paymentId: z.uuid(), status: z.literal('PROCESSING') });
export const paymentSchema = z
  .object({
    status: z.enum([
      'PENDING_OTP',
      'PROCESSING',
      'AWAITING_UNIVERSITY',
      'SUCCEEDED',
      'FAILED',
      'EXPIRED',
    ]),
    deliveryStatus: z
      .enum(['REQUESTED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN', 'SKIPPED_EXPIRED', 'DLQ'])
      .optional()
      .default('UNKNOWN'),
    failureCode: z.string().nullable().optional(),
    otpExpiresAt: z.iso.datetime().nullable().optional(),
    completedAt: z.iso.datetime().nullable().optional(),
  })
  .transform(
    (
      d,
    ): {
      status: 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
      deliveryStatus: 'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
      failureCode?: string;
      otpExpiresAt?: string;
      completedAt?: string;
    } => ({
      status: d.status === 'AWAITING_UNIVERSITY' ? 'PROCESSING' : d.status,
      deliveryStatus:
        d.deliveryStatus === 'SKIPPED_EXPIRED' || d.deliveryStatus === 'DLQ'
          ? 'FAILED'
          : d.deliveryStatus,
      ...(d.failureCode ? { failureCode: d.failureCode } : {}),
      ...(d.otpExpiresAt ? { otpExpiresAt: d.otpExpiresAt } : {}),
      ...(d.completedAt ? { completedAt: d.completedAt } : {}),
    }),
  );
const historySchema = z.object({
  items: z.array(consolidatedHistoryEntrySchema),
  nextCursor: z.string().nullable(),
});

export type HistoryEntry = ConsolidatedHistoryEntry;
export type HistoryStatusFilter = NonNullable<ConsolidatedHistoryEntry['status']>;
export type HistoryFilterParams = {
  cursor?: string;
  mssv?: string;
  status?: HistoryStatusFilter;
  q?: string;
  searchScope?: 'payment' | 'profile';
};

export function paymentHistory(token: string, cursorOrFilters?: string | HistoryFilterParams) {
  const filters: HistoryFilterParams =
    typeof cursorOrFilters === 'string' ? { cursor: cursorOrFilters } : (cursorOrFilters ?? {});
  const params = new URLSearchParams();
  if (filters.q && filters.searchScope === 'profile') params.set('searchScope', 'profile');
  if (filters.cursor) params.set('cursor', filters.cursor);
  if (filters.mssv?.trim()) params.set('mssv', filters.mssv.trim().toUpperCase());
  if (filters.status) params.set('status', filters.status);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  const encoded = params.toString();
  const query = encoded ? `?${encoded}` : '';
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
      invoiceId: invoiceId.trim().toLowerCase(),
      studentId: normalizeStudentId(studentId),
      acceptedTermsVersion: PAYMENT_TERMS_VERSION,
    }),
  );
}

export function reissueOtp(token: string, paymentId: string, key: string) {
  return request(
    '/payments/' + paymentId + '/otp/reissue',
    pendingSchema,
    paymentCommand(token, key, {}),
  );
}

export function verifyOtp(token: string, paymentId: string, otp: string, key: string) {
  return request(
    '/payments/' + paymentId + '/otp/verify',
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
