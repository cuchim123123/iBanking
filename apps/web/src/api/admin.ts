import { normalizedUuidSchema } from '@ibanking/contracts/tuition';
import { nonNegativeVndAmountSchema } from '@ibanking/contracts/vnd-amount';
import { z } from 'zod';

export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export function isAdminAuthError(error: unknown): boolean {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}

const adminErrorEnvelopeSchema = z.union([
  z.object({
    error: z.object({
      code: z.string().optional(),
      message: z.string(),
    }),
  }),
  z.object({
    code: z.string().optional(),
    message: z.string(),
  }),
]);

function extractErrorDetails(body: unknown): { code?: string; message: string } | null {
  const parsed = adminErrorEnvelopeSchema.safeParse(body);
  if (!parsed.success) return null;
  return 'error' in parsed.data ? parsed.data.error : parsed.data;
}

export const adminAccountSchema = z.object({
  customerId: normalizedUuidSchema,
  accountId: normalizedUuidSchema,
  username: z.string().min(1),
  fullName: z.string().min(1),
  phone: z.string().min(1),
  email: z.email(),
  postedBalanceVnd: nonNegativeVndAmountSchema,
  reservedVnd: nonNegativeVndAmountSchema,
  availableBalanceVnd: nonNegativeVndAmountSchema,
});

export const adminAccountListSchema = z.object({
  items: z.array(adminAccountSchema),
});

export type AdminAccount = z.infer<typeof adminAccountSchema>;

async function adminRequest<T>(
  url: string,
  token: string,
  schema: z.ZodType<T>,
  options: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error('Could not reach Banking admin endpoint. Check that services are running.');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const details = extractErrorDetails(body);
    throw new AdminApiError(
      details?.message ?? `Admin request failed (${response.status}).`,
      response.status,
      details?.code,
    );
  }

  return schema.parse(body);
}

export async function listAdminAccounts(token: string): Promise<AdminAccount[]> {
  const result = await adminRequest('/api/admin/v1/accounts', token, adminAccountListSchema);
  return result.items;
}

export async function createAdminAccount(
  token: string,
  input: {
    username: string;
    password: string;
    fullName: string;
    phone: string;
    email: string;
    postedBalanceVnd: string;
  },
): Promise<AdminAccount> {
  return adminRequest('/api/admin/v1/accounts', token, adminAccountSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateAdminAccount(
  token: string,
  customerId: string,
  input: {
    fullName?: string;
    phone?: string;
    email?: string;
    postedBalanceVnd?: string;
  },
): Promise<AdminAccount> {
  return adminRequest(
    `/api/admin/v1/accounts/${encodeURIComponent(customerId)}`,
    token,
    adminAccountSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function deleteAdminAccount(
  token: string,
  customerId: string,
): Promise<{ success: boolean; customerId: string }> {
  return adminRequest(
    `/api/admin/v1/accounts/${encodeURIComponent(customerId)}`,
    token,
    z.object({ success: z.boolean(), customerId: z.string() }),
    { method: 'DELETE' },
  );
}

export async function clearAllAdminAccounts(
  token: string,
): Promise<{ success: boolean; deletedCount: number }> {
  return adminRequest(
    '/api/admin/v1/accounts',
    token,
    z.object({ success: z.boolean(), deletedCount: z.number() }),
    { method: 'DELETE' },
  );
}

export function describeAdminError(error: unknown): string {
  return error instanceof Error ? error.message : 'Admin request failed.';
}
