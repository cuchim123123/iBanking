import { Injectable } from '@nestjs/common';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { LookupResult, ObligationReadPort, ObligationView } from '../application/ports/obligation-read.port';

type LookupRow = Pick<ObligationView, 'studentId' | 'fullName'> & {
  [Field in 'obligationId' | 'version' | 'amountVnd' | 'status']: ObligationView[Field] | null;
};

@Injectable()
export class ObligationDao implements ObligationReadPort {
  constructor(private readonly db: Postgres) {}

  async lookupObligation(obligationId: string): Promise<LookupResult> {
    const [row] = await this.db.read<ObligationView>(
      `SELECT s.mssv AS "studentId", s.full_name AS "fullName", o.id AS "obligationId",
        o.version, o.amount_vnd::text AS "amountVnd", o.status
        FROM obligations o JOIN students s ON o.mssv = s.mssv WHERE o.id = $1`, [obligationId],
    );
    return row ? { kind: 'found', obligation: row } : { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
  }

  async lookup(studentId: string): Promise<LookupResult> {
    const [row] = await this.db.read<LookupRow>(
      `SELECT s.mssv AS "studentId", s.full_name AS "fullName", o.id AS "obligationId",
        o.version, o.amount_vnd::text AS "amountVnd", o.status
        FROM students s LEFT JOIN obligations o ON o.mssv = s.mssv WHERE s.mssv = $1`,
      [studentId],
    );
    if (!row) return { kind: 'missing', code: 'STUDENT_NOT_FOUND' };
    const { obligationId, version, amountVnd, status } = row;
    if (obligationId === null || version === null || amountVnd === null || status === null) {
      return { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
    }
    return { kind: 'found', obligation: { ...row, obligationId, version, amountVnd, status } };
  }
}
