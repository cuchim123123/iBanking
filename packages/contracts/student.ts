import { z } from 'zod';
import { utcMicrosecondIsoSchema } from './timestamps';
import { studentIdSchema } from './tuition';

export const enrollmentStatusSchema = z.enum(['ACTIVE', 'SUSPENDED', 'GRADUATED', 'WITHDRAWN']);
export type EnrollmentStatus = z.infer<typeof enrollmentStatusSchema>;

export const studentFullNameSchema = z.string().trim().min(1).max(128);
export const studentFacultySchema = z.string().trim().min(1).max(128);

export const studentProfileSchema = z.strictObject({
  mssv: studentIdSchema,
  fullName: studentFullNameSchema,
  faculty: studentFacultySchema,
  enrollmentStatus: enrollmentStatusSchema,
  studentVersion: z.number().int().positive(),
  updatedAt: z.string().min(1),
});
export type StudentProfile = z.infer<typeof studentProfileSchema>;

export const createStudentRequestSchema = z.strictObject({
  mssv: studentIdSchema,
  fullName: studentFullNameSchema,
  faculty: studentFacultySchema.default('General Studies'),
  enrollmentStatus: enrollmentStatusSchema.default('ACTIVE'),
});
export type CreateStudentRequest = z.infer<typeof createStudentRequestSchema>;

export const updateStudentRequestSchema = z
  .strictObject({
    fullName: studentFullNameSchema.optional(),
    faculty: studentFacultySchema.optional(),
    enrollmentStatus: enrollmentStatusSchema.optional(),
  })
  .refine(
    (data) =>
      data.fullName !== undefined ||
      data.faculty !== undefined ||
      data.enrollmentStatus !== undefined,
    { message: 'At least one field (fullName, faculty, enrollmentStatus) must be provided' },
  );
export type UpdateStudentRequest = z.infer<typeof updateStudentRequestSchema>;

export const bulkImportStudentsRequestSchema = z.strictObject({
  students: z.array(createStudentRequestSchema).min(1).max(200),
});
export type BulkImportStudentsRequest = z.infer<typeof bulkImportStudentsRequestSchema>;

export const studentListResponseSchema = z.strictObject({
  items: z.array(studentProfileSchema),
});
export type StudentListResponse = z.infer<typeof studentListResponseSchema>;

export const studentPageResponseSchema = studentListResponseSchema.extend({
  nextCursor: studentIdSchema.nullable(),
});
export type StudentPageResponse = z.infer<typeof studentPageResponseSchema>;

export const syncStudentSnapshotsRequestSchema = z.strictObject({
  students: z.array(studentProfileSchema).min(1).max(500),
});
export type SyncStudentSnapshotsRequest = z.infer<typeof syncStudentSnapshotsRequestSchema>;

export const studentSnapshotSyncSummarySchema = z.strictObject({
  received: z.number().int().min(0),
  applied: z.number().int().min(0),
  staleSkipped: z.number().int().min(0),
});
export type StudentSnapshotSyncSummary = z.infer<typeof studentSnapshotSyncSummarySchema>;

export const reconcileStudentSnapshotsResponseSchema = z.strictObject({
  fetched: z.number().int().min(0),
  applied: z.number().int().min(0),
  staleSkipped: z.number().int().min(0),
});
export type ReconcileStudentSnapshotsResponse = z.infer<
  typeof reconcileStudentSnapshotsResponseSchema
>;

export const studentEventPayloadSchema = z.strictObject({
  mssv: studentIdSchema,
  fullName: studentFullNameSchema,
  faculty: studentFacultySchema,
  enrollmentStatus: enrollmentStatusSchema,
  studentVersion: z.number().int().positive(),
  updatedAt: utcMicrosecondIsoSchema,
});
export type StudentEventPayload = z.infer<typeof studentEventPayloadSchema>;

function studentEventSchema<T extends string>(eventType: T) {
  return z.strictObject({
    eventId: z.uuid(),
    schemaVersion: z.literal(1),
    eventType: z.literal(eventType),
    aggregateType: z.literal('Student'),
    aggregateId: studentIdSchema,
    aggregateVersion: z.number().int().positive(),
    occurredAtUs: utcMicrosecondIsoSchema,
    correlationId: z.string().min(1).max(128).optional(),
    payload: studentEventPayloadSchema,
  });
}

export const studentDomainEventSchema = z.discriminatedUnion('eventType', [
  studentEventSchema('student.registered.v1'),
  studentEventSchema('student.profile-updated.v1'),
  studentEventSchema('student.status-changed.v1'),
]);
export type StudentDomainEvent = z.infer<typeof studentDomainEventSchema>;
export type StudentEventType = StudentDomainEvent['eventType'];
