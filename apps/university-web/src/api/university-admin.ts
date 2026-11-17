import {
  enrollmentStatusSchema,
  reconcileStudentSnapshotsResponseSchema,
  studentListResponseSchema,
  studentProfileSchema,
  type EnrollmentStatus,
  type ReconcileStudentSnapshotsResponse,
  type StudentProfile,
} from '@ibanking/contracts/student';
import { normalizedUuidSchema, studentIdSchema } from '@ibanking/contracts/tuition';
import { positiveVndAmountSchema } from '@ibanking/contracts/vnd-amount';
import { z } from 'zod';

export class UniversityAdminApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'UniversityAdminApiError';
  }
}

export function isUniversityAdminAuthError(error: unknown): boolean {
  return error instanceof UniversityAdminApiError && (error.status === 401 || error.status === 403);
}

const errorEnvelopeSchema = z.object({
  code: z.string().optional(),
  message: z.string(),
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

export const universityStudentSchema = z.object({
  mssv: studentIdSchema,
  fullName: z.string().min(1),
  faculty: z.string().min(1).default('General Studies'),
  enrollmentStatus: enrollmentStatusSchema.default('ACTIVE'),
  studentVersion: z.number().int().positive().optional(),
  updatedAt: z.string().optional(),
  obligation: adminObligationSchema.nullable(),
});

export type UniversityStudent = z.infer<typeof universityStudentSchema>;
export type { EnrollmentStatus, StudentProfile };

async function universityAdminRequest<T>(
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
    throw new Error('Could not reach University admin endpoint. Check that services are running.');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = errorEnvelopeSchema.safeParse(body);
    throw new UniversityAdminApiError(
      parsed.success ? parsed.data.message : `University request failed (${response.status}).`,
      response.status,
      parsed.success ? parsed.data.code : undefined,
    );
  }

  return schema.parse(body);
}

export async function listDirectoryStudents(token: string): Promise<StudentProfile[]> {
  const result = await universityAdminRequest(
    '/student-admin/students',
    token,
    studentListResponseSchema,
  );
  return result.items;
}

export async function listTuitionObligations(token: string) {
  const result = await universityAdminRequest(
    '/tuition-admin/obligations',
    token,
    tuitionObligationListSchema,
  );
  return result.items;
}

export async function listUniversityStudents(token: string): Promise<UniversityStudent[]> {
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
  const merged = new Map<string, UniversityStudent>();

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

export async function createUniversityStudent(
  token: string,
  input: {
    mssv: string;
    fullName: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
    amountVnd?: string;
  },
): Promise<UniversityStudent> {
  const profile = await universityAdminRequest(
    '/student-admin/students',
    token,
    studentProfileSchema,
    {
      method: 'POST',
      body: JSON.stringify({
        mssv: input.mssv,
        fullName: input.fullName,
        ...(input.faculty ? { faculty: input.faculty } : {}),
        ...(input.enrollmentStatus ? { enrollmentStatus: input.enrollmentStatus } : {}),
      }),
    },
  );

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

export async function updateUniversityStudent(
  token: string,
  mssv: string,
  input: {
    fullName?: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
  },
): Promise<StudentProfile> {
  return universityAdminRequest(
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
): Promise<UniversityStudent> {
  const view = await universityAdminRequest(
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

export async function markStudentObligationPaid(
  token: string,
  mssv: string,
): Promise<UniversityStudent> {
  const view = await universityAdminRequest(
    `/tuition-admin/students/${encodeURIComponent(mssv)}/obligation/mark-paid`,
    token,
    tuitionObligationViewSchema,
    {
      method: 'POST',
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

export async function reconcileStudentSnapshots(
  token: string,
): Promise<ReconcileStudentSnapshotsResponse> {
  return universityAdminRequest(
    '/tuition-admin/student-snapshots/reconcile',
    token,
    reconcileStudentSnapshotsResponseSchema,
    { method: 'POST' },
  );
}

export async function deleteUniversityStudent(
  token: string,
  mssv: string,
): Promise<{ success: boolean; mssv: string }> {
  await Promise.allSettled([
    universityAdminRequest(
      `/tuition-admin/students/${encodeURIComponent(mssv)}`,
      token,
      z.object({ success: z.boolean(), mssv: z.string() }).passthrough(),
      { method: 'DELETE' },
    ),
    universityAdminRequest(
      `/student-admin/students/${encodeURIComponent(mssv)}`,
      token,
      z.object({ success: z.boolean(), mssv: z.string() }).passthrough(),
      { method: 'DELETE' },
    ),
  ]);
  return { success: true, mssv };
}

export async function clearAllUniversityStudents(token: string): Promise<{ success: boolean }> {
  await Promise.allSettled([
    universityAdminRequest(
      '/tuition-admin/students',
      token,
      z.object({ success: z.boolean() }).passthrough(),
      { method: 'DELETE' },
    ),
    universityAdminRequest(
      '/student-admin/students',
      token,
      z.object({ success: z.boolean() }).passthrough(),
      { method: 'DELETE' },
    ),
  ]);
  return { success: true };
}

export async function deleteStudentObligation(
  token: string,
  mssv: string,
): Promise<{ success: boolean; mssv: string }> {
  return universityAdminRequest(
    `/tuition-admin/students/${encodeURIComponent(mssv)}/obligation`,
    token,
    z.object({ success: z.boolean(), mssv: z.string() }).passthrough(),
    { method: 'DELETE' },
  );
}

export function describeUniversityAdminError(error: unknown): string {
  return error instanceof Error ? error.message : 'University admin request failed.';
}
