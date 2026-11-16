import {
  enrollmentStatusSchema,
  studentListResponseSchema,
  studentProfileSchema,
  type EnrollmentStatus,
  type StudentProfile,
} from '@ibanking/contracts/student';
import { normalizedUuidSchema, studentIdSchema } from '@ibanking/contracts/tuition';
import {
  nonNegativeVndAmountSchema,
  positiveVndAmountSchema,
} from '@ibanking/contracts/vnd-amount';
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

export const adminObligationSchema = z.object({
  obligationId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  version: z.string().min(1),
  status: z.enum(['OPEN', 'PAID']),
});

export const tuitionObligationViewSchema = z.object({
  mssv: studentIdSchema,
  fullName: z.string().min(1),
  faculty: z.string().min(1).optional(),
  enrollmentStatus: enrollmentStatusSchema.optional(),
  obligation: adminObligationSchema.nullable(),
});

export const tuitionObligationListSchema = z.object({
  items: z.array(tuitionObligationViewSchema),
});

export const adminStudentSchema = z.object({
  mssv: studentIdSchema,
  fullName: z.string().min(1),
  faculty: z.string().min(1).default('General Studies'),
  enrollmentStatus: enrollmentStatusSchema.default('ACTIVE'),
  studentVersion: z.number().int().positive().optional(),
  updatedAt: z.string().optional(),
  obligation: adminObligationSchema.nullable(),
});

export type AdminAccount = z.infer<typeof adminAccountSchema>;
export type AdminStudent = z.infer<typeof adminStudentSchema>;
export type AdminStudentProfile = StudentProfile;
export type { EnrollmentStatus };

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
    throw new Error('Could not reach admin endpoint. Check that services are running.');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const details = extractErrorDetails(body);
    throw new AdminApiError(
      details ? details.message : 'Admin request failed.',
      response.status,
      details?.code,
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error('Admin endpoint returned an unexpected payload.');
  }
  return parsed.data;
}

export async function listAdminAccounts(token: string): Promise<AdminAccount[]> {
  const result = await adminRequest('/api/admin/v1/accounts', token, adminAccountListSchema);
  return result.items;
}

export function createAdminAccount(
  token: string,
  input: {
    username: string;
    password: string;
    fullName: string;
    phone: string;
    email: string;
    postedBalanceVnd?: string;
  },
): Promise<AdminAccount> {
  return adminRequest('/api/admin/v1/accounts', token, adminAccountSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateAdminAccount(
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

export async function listDirectoryStudents(token: string): Promise<StudentProfile[]> {
  const result = await adminRequest('/student-admin/students', token, studentListResponseSchema);
  return result.items;
}

export async function listTuitionObligations(token: string) {
  const result = await adminRequest(
    '/tuition-admin/obligations',
    token,
    tuitionObligationListSchema,
  );
  return result.items;
}

export async function listAdminStudents(token: string): Promise<AdminStudent[]> {
  const [directoryResult, tuitionResult] = await Promise.allSettled([
    listDirectoryStudents(token),
    listTuitionObligations(token),
  ]);

  if (directoryResult.status === 'rejected' && tuitionResult.status === 'rejected') {
    throw directoryResult.reason;
  }

  const profiles = directoryResult.status === 'fulfilled' ? directoryResult.value : [];
  const obligations = tuitionResult.status === 'fulfilled' ? tuitionResult.value : [];
  const obligationByMssv = new Map(obligations.map((item) => [item.mssv, item] as const));
  const merged = new Map<string, AdminStudent>();

  for (const profile of profiles) {
    const tuition = obligationByMssv.get(profile.mssv);
    merged.set(profile.mssv, {
      mssv: profile.mssv,
      fullName: profile.fullName,
      faculty: profile.faculty,
      enrollmentStatus: profile.enrollmentStatus,
      studentVersion: profile.studentVersion,
      updatedAt: profile.updatedAt,
      obligation: tuition?.obligation ?? null,
    });
  }

  for (const item of obligations) {
    if (!merged.has(item.mssv)) {
      merged.set(item.mssv, {
        mssv: item.mssv,
        fullName: item.fullName,
        faculty: item.faculty ?? 'General Studies',
        enrollmentStatus: item.enrollmentStatus ?? 'ACTIVE',
        obligation: item.obligation,
      });
    }
  }

  return [...merged.values()].sort((a, b) => a.mssv.localeCompare(b.mssv));
}

export async function createAdminStudent(
  token: string,
  input: {
    mssv: string;
    fullName: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
    amountVnd?: string;
  },
): Promise<AdminStudent> {
  const profile = await adminRequest('/student-admin/students', token, studentProfileSchema, {
    method: 'POST',
    body: JSON.stringify({
      mssv: input.mssv,
      fullName: input.fullName,
      ...(input.faculty ? { faculty: input.faculty } : {}),
      ...(input.enrollmentStatus ? { enrollmentStatus: input.enrollmentStatus } : {}),
    }),
  });

  if (!input.amountVnd) {
    return {
      mssv: profile.mssv,
      fullName: profile.fullName,
      faculty: profile.faculty,
      enrollmentStatus: profile.enrollmentStatus,
      studentVersion: profile.studentVersion,
      updatedAt: profile.updatedAt,
      obligation: null,
    };
  }

  const obligationResult = await setStudentObligation(token, profile.mssv, input.amountVnd);
  return {
    mssv: profile.mssv,
    fullName: profile.fullName,
    faculty: profile.faculty,
    enrollmentStatus: profile.enrollmentStatus,
    studentVersion: profile.studentVersion,
    updatedAt: profile.updatedAt,
    obligation: obligationResult.obligation,
  };
}

export async function updateAdminStudent(
  token: string,
  mssv: string,
  input: {
    fullName?: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
  },
): Promise<StudentProfile> {
  return adminRequest(
    `/student-admin/students/${encodeURIComponent(mssv)}`,
    token,
    studentProfileSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function setStudentObligation(
  token: string,
  mssv: string,
  amountVnd: string,
): Promise<AdminStudent> {
  const view = await adminRequest(
    `/tuition-admin/students/${encodeURIComponent(mssv)}/obligation`,
    token,
    tuitionObligationViewSchema,
    {
      method: 'PUT',
      body: JSON.stringify({ amountVnd }),
    },
  );
  return {
    mssv: view.mssv,
    fullName: view.fullName,
    faculty: view.faculty ?? 'General Studies',
    enrollmentStatus: view.enrollmentStatus ?? 'ACTIVE',
    obligation: view.obligation,
  };
}

export function describeAdminError(error: unknown): string {
  return error instanceof Error ? error.message : 'Admin request failed.';
}
