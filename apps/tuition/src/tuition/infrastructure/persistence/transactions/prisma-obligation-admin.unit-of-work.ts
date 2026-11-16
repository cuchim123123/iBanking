import { Injectable } from '@nestjs/common';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { PrismaService } from '../../../../database/prisma.service';
import {
  appendTuitionOutboxEvent,
  nextTuitionAggregateVersion,
  prismaTuitionOutboxRunner,
} from '../../../../database/tuition-outbox.writer';
import type { ObligationAdminView } from '../../../application/ports/dao/obligation-admin-read.dao.port';
import type { ObligationAdminUnitOfWork } from '../../../application/ports/transactions/obligation-admin.unit-of-work.port';
import { StudentId, type TuitionFee, TuitionObligation } from '../../../domain';

type SnapshotRow = {
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
};

type LockedObligationRow = {
  id: string;
  mssv: string;
  amount_vnd: bigint;
  version: string;
  status: string;
  tuition_version: bigint;
};

@Injectable()
export class PrismaObligationAdminUnitOfWork implements ObligationAdminUnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  async syncStudentSnapshot(profile: StudentProfile): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO student_snapshots (
        mssv,
        full_name,
        faculty,
        enrollment_status,
        student_version,
        updated_at
      )
      VALUES (
        ${profile.mssv},
        ${profile.fullName},
        ${profile.faculty},
        ${profile.enrollmentStatus},
        ${BigInt(profile.studentVersion)},
        ${profile.updatedAt}::timestamptz
      )
      ON CONFLICT (mssv) DO UPDATE
      SET
        full_name = EXCLUDED.full_name,
        faculty = EXCLUDED.faculty,
        enrollment_status = EXCLUDED.enrollment_status,
        student_version = EXCLUDED.student_version,
        updated_at = EXCLUDED.updated_at
      WHERE EXCLUDED.student_version >= student_snapshots.student_version
    `;
  }

  async upsertOpenObligation(params: {
    studentId: StudentId;
    newObligationId: string;
    amount: TuitionFee;
  }): Promise<
    { kind: 'created' | 'updated'; student: ObligationAdminView } | { kind: 'student_not_found' }
  > {
    return this.prisma.$transaction(async (tx) => {
      const lockedSnapshots = await tx.$queryRaw<SnapshotRow[]>`
        SELECT
          mssv,
          full_name AS "fullName",
          faculty,
          enrollment_status AS "enrollmentStatus"
        FROM student_snapshots
        WHERE upper(mssv) = ${params.studentId.value}
        FOR UPDATE
      `;
      if (lockedSnapshots.length === 0) {
        return { kind: 'student_not_found' };
      }

      const studentRow = lockedSnapshots[0]!;
      const lockedObligations = await tx.$queryRaw<LockedObligationRow[]>`
        SELECT id::text, mssv, amount_vnd, version, status, tuition_version
        FROM obligations
        WHERE mssv = ${studentRow.mssv}
        FOR UPDATE
      `;

      const runner = prismaTuitionOutboxRunner(tx);

      if (lockedObligations.length === 0) {
        const obligation = TuitionObligation.create({
          id: params.newObligationId,
          studentId: studentRow.mssv,
          amount: params.amount,
          version: '1',
          status: 'OPEN',
        });

        const nextTuitionVersion = await nextTuitionAggregateVersion(runner, obligation.id);
        const inserted = await tx.$queryRaw<Array<{ updatedAtUs: string }>>`
          INSERT INTO obligations (
            id, mssv, amount_vnd, version, status, tuition_version, updated_at
          )
          VALUES (
            ${obligation.id}::uuid,
            ${studentRow.mssv},
            ${obligation.amount.amount},
            ${obligation.version},
            ${obligation.status},
            ${BigInt(nextTuitionVersion)},
            clock_timestamp()
          )
          RETURNING to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
        `;

        const updatedAtUs = inserted[0]!.updatedAtUs;
        await appendTuitionOutboxEvent(runner, {
          eventType: 'tuition.obligation.issued.v1',
          obligationId: obligation.id,
          aggregateVersion: nextTuitionVersion,
          occurredAtUs: updatedAtUs,
          partitionKey: obligation.id,
          payload: {
            obligationId: obligation.id,
            mssv: StudentId.from(studentRow.mssv).value,
            amountVnd: obligation.amountVnd,
            version: obligation.version,
            status: 'OPEN',
            tuitionVersion: nextTuitionVersion,
            updatedAt: updatedAtUs,
          },
        });

        return {
          kind: 'created',
          student: {
            mssv: StudentId.from(studentRow.mssv).value,
            fullName: studentRow.fullName,
            faculty: studentRow.faculty,
            enrollmentStatus: studentRow.enrollmentStatus,
            obligation: {
              obligationId: obligation.id,
              amountVnd: obligation.amountVnd,
              version: obligation.version,
              status: obligation.status,
            },
          },
        };
      }

      const currentRow = lockedObligations[0]!;
      const obligation = TuitionObligation.reconstitute({
        id: currentRow.id,
        studentId: currentRow.mssv,
        amount: currentRow.amount_vnd.toString(),
        version: currentRow.version,
        status: currentRow.status === 'PAID' ? 'PAID' : 'OPEN',
      });

      const changed = obligation.reviseFee(params.amount);
      if (changed) {
        const nextTuitionVersion = await nextTuitionAggregateVersion(runner, obligation.id);
        const updatedRows = await tx.$queryRaw<Array<{ updatedAtUs: string }>>`
          UPDATE obligations
          SET
            amount_vnd = ${obligation.amount.amount},
            version = ${obligation.version},
            tuition_version = ${BigInt(nextTuitionVersion)},
            updated_at = clock_timestamp()
          WHERE id = ${obligation.id}::uuid
          RETURNING to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
        `;
        const updatedAtUs = updatedRows[0]!.updatedAtUs;
        await appendTuitionOutboxEvent(runner, {
          eventType: 'tuition.obligation.issued.v1',
          obligationId: obligation.id,
          aggregateVersion: nextTuitionVersion,
          occurredAtUs: updatedAtUs,
          partitionKey: obligation.id,
          payload: {
            obligationId: obligation.id,
            mssv: StudentId.from(studentRow.mssv).value,
            amountVnd: obligation.amountVnd,
            version: obligation.version,
            status: obligation.status,
            tuitionVersion: nextTuitionVersion,
            updatedAt: updatedAtUs,
          },
        });
      }

      return {
        kind: 'updated',
        student: {
          mssv: StudentId.from(studentRow.mssv).value,
          fullName: studentRow.fullName,
          faculty: studentRow.faculty,
          enrollmentStatus: studentRow.enrollmentStatus,
          obligation: {
            obligationId: obligation.id,
            amountVnd: obligation.amountVnd,
            version: obligation.version,
            status: obligation.status,
          },
        },
      };
    });
  }
}
