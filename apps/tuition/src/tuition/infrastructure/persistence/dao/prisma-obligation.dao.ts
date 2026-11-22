import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  LookupResult,
  ObligationReadPort,
} from '../../../application/ports/dao/obligation-read.dao.port';
import { StudentId, TuitionObligation } from '../../../domain';

type ObligationJoinedRow = {
  obligationId: string;
  mssv: string;
  fullName: string | null;
  amountVnd: bigint;
  version: string;
  status: string;
};

@Injectable()
export class PrismaObligationDao implements ObligationReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async lookupObligation(obligationId: string): Promise<LookupResult> {
    const rows = await this.prisma.$queryRaw<ObligationJoinedRow[]>`
      SELECT
        o.id::text AS "obligationId",
        o.mssv AS mssv,
        s.full_name AS "fullName",
        o.amount_vnd AS "amountVnd",
        o.version AS version,
        o.status AS status
      FROM obligations o
      LEFT JOIN student_snapshots s ON s.mssv = o.mssv
      WHERE o.id = ${obligationId}::uuid
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      return { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
    }

    const obligation = TuitionObligation.reconstitute({
      id: row.obligationId,
      studentId: row.mssv,
      amount: row.amountVnd.toString(),
      version: row.version,
      status: row.status === 'PAID' ? 'PAID' : 'OPEN',
    });

    return {
      kind: 'found',
      obligation: {
        studentId: obligation.studentId.value,
        fullName: row.fullName ?? obligation.studentId.value,
        obligationId: obligation.id,
        version: obligation.version,
        amountVnd: obligation.amountVnd,
        status: obligation.status,
      },
    };
  }

  async lookup(studentId: string): Promise<LookupResult> {
    const normalizedId = StudentId.from(studentId).value;
    const rows = await this.prisma.$queryRaw<ObligationJoinedRow[]>`
      SELECT
        o.id::text AS "obligationId",
        o.mssv AS mssv,
        s.full_name AS "fullName",
        o.amount_vnd AS "amountVnd",
        o.version AS version,
        o.status AS status
      FROM obligations o
      LEFT JOIN student_snapshots s ON s.mssv = o.mssv
      WHERE o.mssv = ${normalizedId}
      ORDER BY CASE WHEN o.status = 'OPEN' THEN 0 ELSE 1 END, o.updated_at DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      const snapshot = await this.prisma.$queryRaw<Array<{ mssv: string }>>`
        SELECT mssv FROM student_snapshots WHERE mssv = ${normalizedId} LIMIT 1
      `;
      return {
        kind: 'missing',
        code: snapshot.length > 0 ? 'OBLIGATION_NOT_FOUND' : 'STUDENT_NOT_FOUND',
      };
    }

    const obligation = TuitionObligation.reconstitute({
      id: row.obligationId,
      studentId: normalizedId,
      amount: row.amountVnd.toString(),
      version: row.version,
      status: row.status === 'PAID' ? 'PAID' : 'OPEN',
    });

    return {
      kind: 'found',
      obligation: {
        studentId: obligation.studentId.value,
        fullName: row.fullName ?? obligation.studentId.value,
        obligationId: obligation.id,
        version: obligation.version,
        amountVnd: obligation.amountVnd,
        status: obligation.status,
      },
    };
  }
}
