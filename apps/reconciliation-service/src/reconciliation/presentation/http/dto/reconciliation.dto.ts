import { z } from 'zod';

const paymentIdItemSchema = z.string().trim().min(1).max(128);

export const reconcileTerminalsBodySchema = z.object({
  actor: z.string().trim().min(1).max(128).optional().default('admin'),
  cursor: z.string().trim().min(1).max(256).nullable().optional().default(null),
});

export type ReconcileTerminalsBodyDto = z.infer<typeof reconcileTerminalsBodySchema>;

export const discrepancyIdSchema = z.string().trim().min(1).max(128);

export const discrepancyIdParamSchema = z.object({
  id: discrepancyIdSchema,
});

export const listDiscrepanciesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export const auditAccountingLagBodySchema = z.object({
  paymentIds: z.array(paymentIdItemSchema).max(500).default([]),
  thresholdSeconds: z.coerce.number().int().min(1).max(604800).optional().default(60),
});

export type AuditAccountingLagBodyDto = z.infer<typeof auditAccountingLagBodySchema>;

export const auditOrphanHoldsBodySchema = z.object({
  paymentIds: z.array(paymentIdItemSchema).max(500).default([]),
  thresholdMinutes: z.coerce.number().int().min(1).max(10080).optional().default(20),
  autoRelease: z.literal(false, { error: 'This endpoint only audits reservations' }).optional(),
});

export type AuditOrphanHoldsBodyDto = z.infer<typeof auditOrphanHoldsBodySchema>;

export const redriveWorkBodySchema = z.object({
  workId: z.string().trim().min(1).max(128),
  serviceName: z.string().trim().min(1).max(128),
  actor: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(1000),
  previousAttempts: z.coerce.number().int().min(0).max(1000).optional().default(0),
});

export type RedriveWorkBodyDto = z.infer<typeof redriveWorkBodySchema>;
