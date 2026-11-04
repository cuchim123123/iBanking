import { z } from 'zod';

const amount = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
export const profileSchema = z.object({ fullName: z.string(), phone: z.string(), email: z.email() });
export const balanceSchema = z.object({ postedBalanceVnd: amount, availableBalanceVnd: amount });
export const tuitionSchema = z.object({
  student: z.object({ studentId: z.string(), fullName: z.string() }),
  invoice: z.object({ invoiceId: z.uuid(), amountVnd: amount, status: z.enum(['UNPAID', 'PAID']) }),
});
const tokenSchema = z.object({ accessToken: z.string().min(1) });
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

async function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, { ...options, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new Error('Could not reach Banking. Please try again.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const result = errorSchema.safeParse(body);
    throw new Error(result.success ? result.data.error.message : 'Banking is temporarily unavailable.');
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
  return Promise.all([request('/me', profileSchema, options), request('/wallet', balanceSchema, options)]);
}

export function lookupTuition(token: string, studentId: string) {
  return request(`/students/${encodeURIComponent(studentId)}/tuition`, tuitionSchema, {
    headers: { authorization: `Bearer ${token}` },
  });
}
