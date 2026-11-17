import { z } from 'zod';
import { AdminApiError } from './admin';

export const DURABILITY_DATASETS = [
  'payments',
  'balances',
  'holds',
  'work',
  'journals',
  'university',
  'outbox_events',
  'notifications',
  'mongo',
  'inbox_quarantine',
] as const;

export type DurabilityDataset = (typeof DURABILITY_DATASETS)[number];

export type DurabilityCellValue = string | number | boolean | null;

const cellValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const durabilityInspectionResultSchema = z.object({
  dataset: z.enum(DURABILITY_DATASETS),
  queriedAt: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), cellValueSchema)),
});

export type DurabilityInspectionResult = z.infer<typeof durabilityInspectionResultSchema>;

export const crashBarrierStatusSchema = z.object({
  active: z.boolean(),
  target: z.enum(['journal_entries', 'holds']).nullable(),
  expiresAt: z.string().nullable(),
});

export type CrashBarrierStatus = z.infer<typeof crashBarrierStatusSchema>;

export const redriveResultSchema = z.object({
  workId: z.string(),
  rescheduled: z.boolean(),
});

export const replayCallbackResultSchema = z.object({
  httpStatus: z.number(),
  mode: z.enum(['duplicate', 'tampered']),
  eventId: z.string(),
  paymentId: z.string(),
});

export type ReplayCallbackResult = z.infer<typeof replayCallbackResultSchema>;

const errorEnvelopeSchema = z.union([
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

async function durabilityRequest<T>(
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
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Banking API unreachable (`banking` container may be stopped).');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedErr = errorEnvelopeSchema.safeParse(body);
    const details = parsedErr.success
      ? 'error' in parsedErr.data
        ? parsedErr.data.error
        : parsedErr.data
      : null;
    throw new AdminApiError(
      details?.message ?? `HTTP ${response.status}`,
      response.status,
      details?.code,
    );
  }

  return schema.parse(body);
}

export function inspectDurabilityDataset(
  token: string,
  dataset: DurabilityDataset,
  paymentId?: string,
): Promise<DurabilityInspectionResult> {
  const params = new URLSearchParams({ dataset });
  if (paymentId?.trim()) {
    params.set('paymentId', paymentId.trim());
  }
  return durabilityRequest(
    `/api/admin/v1/durability/inspect?${params.toString()}`,
    token,
    durabilityInspectionResultSchema,
  );
}

export function getCrashBarrier(token: string): Promise<CrashBarrierStatus> {
  return durabilityRequest('/api/admin/v1/durability/barrier', token, crashBarrierStatusSchema);
}

export function holdCrashBarrier(
  token: string,
  target: 'journal_entries' | 'holds',
  durationSeconds = 20,
): Promise<CrashBarrierStatus> {
  return durabilityRequest('/api/admin/v1/durability/barrier', token, crashBarrierStatusSchema, {
    method: 'POST',
    body: JSON.stringify({ action: 'hold', target, durationSeconds }),
  });
}

export function releaseCrashBarrier(token: string): Promise<CrashBarrierStatus> {
  return durabilityRequest('/api/admin/v1/durability/barrier', token, crashBarrierStatusSchema, {
    method: 'POST',
    body: JSON.stringify({ action: 'release' }),
  });
}

export function redriveStalledWork(
  token: string,
  workId: string,
  reason = 'Manual operator re-drive via Durability UI',
): Promise<{ workId: string; rescheduled: boolean }> {
  return durabilityRequest('/api/admin/v1/durability/redrive', token, redriveResultSchema, {
    method: 'POST',
    body: JSON.stringify({ workId: workId.trim(), reason }),
  });
}

export function replayUniversityCallback(
  token: string,
  paymentId: string,
  mode: 'duplicate' | 'tampered',
): Promise<ReplayCallbackResult> {
  return durabilityRequest(
    '/api/admin/v1/durability/replay-callback',
    token,
    replayCallbackResultSchema,
    {
      method: 'POST',
      body: JSON.stringify({ paymentId: paymentId.trim(), mode }),
    },
  );
}
