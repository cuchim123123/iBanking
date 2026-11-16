import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client-student';
import {
  KAFKA_TOPICS,
  studentDomainEventSchema,
  type EnrollmentStatus,
  type StudentDomainEvent,
  type StudentEventType,
} from '@ibanking/contracts';

export async function appendStudentOutboxEvent(
  tx: Prisma.TransactionClient,
  draft: {
    readonly eventType: StudentEventType;
    readonly mssv: string;
    readonly fullName: string;
    readonly faculty: string;
    readonly enrollmentStatus: EnrollmentStatus;
    readonly studentVersion: number;
    readonly updatedAtUs: string;
  },
): Promise<StudentDomainEvent> {
  const validated = studentDomainEventSchema.parse({
    eventId: randomUUID().toLowerCase(),
    schemaVersion: 1,
    eventType: draft.eventType,
    aggregateType: 'Student',
    aggregateId: draft.mssv,
    aggregateVersion: draft.studentVersion,
    occurredAtUs: draft.updatedAtUs,
    payload: {
      mssv: draft.mssv,
      fullName: draft.fullName,
      faculty: draft.faculty,
      enrollmentStatus: draft.enrollmentStatus,
      studentVersion: draft.studentVersion,
      updatedAt: draft.updatedAtUs,
    },
  });

  await tx.$executeRaw`
    INSERT INTO outbox_events (
      id,
      aggregate_type,
      aggregate_id,
      aggregate_version,
      event_type,
      topic,
      partition_key,
      payload,
      occurred_at
    )
    VALUES (
      ${validated.eventId}::uuid,
      ${validated.aggregateType},
      ${validated.aggregateId},
      ${BigInt(validated.aggregateVersion)},
      ${validated.eventType},
      ${KAFKA_TOPICS.STUDENT_EVENTS},
      ${validated.aggregateId},
      ${JSON.stringify(validated)}::jsonb,
      ${validated.occurredAtUs}::timestamptz
    )
  `;

  return validated;
}
