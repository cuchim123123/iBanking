import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  LookupResult,
  ObligationReadPort,
} from '../../../application/ports/dao/obligation-read.dao.port';
import { StudentId } from '../../../domain/student-id';
import { TuitionFee } from '../../../domain/tuition-fee';

@Injectable()
export class PrismaObligationDao implements ObligationReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async lookupObligation(obligationId: string): Promise<LookupResult> {
    const row = await this.prisma.obligation.findUnique({
      where: { id: obligationId.trim().toLowerCase() },
      include: { student: true },
    });
    if (!row) {
      return { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
    }
    return {
      kind: 'found',
      obligation: {
        studentId: StudentId.from(row.student.mssv).value,
        fullName: row.student.fullName,
        obligationId: row.id,
        version: row.version,
        amountVnd: TuitionFee.from(row.amountVnd).toString(),
        status: row.status as 'OPEN' | 'PAID',
      },
    };
  }

  async lookup(studentId: string): Promise<LookupResult> {
    const normalized = StudentId.from(studentId).value;
    const student =
      (await this.prisma.student.findUnique({
        where: { mssv: normalized },
        include: { obligations: true },
      })) ??
      (await this.prisma.student.findFirst({
        where: { mssv: { equals: normalized, mode: 'insensitive' } },
        orderBy: { mssv: 'asc' },
        include: { obligations: true },
      }));
    if (!student) {
      return { kind: 'missing', code: 'STUDENT_NOT_FOUND' };
    }
    const obligation = student.obligations[0];
    if (!obligation) {
      return { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
    }
    return {
      kind: 'found',
      obligation: {
        studentId: StudentId.from(student.mssv).value,
        fullName: student.fullName,
        obligationId: obligation.id,
        version: obligation.version,
        amountVnd: TuitionFee.from(obligation.amountVnd).toString(),
        status: obligation.status as 'OPEN' | 'PAID',
      },
    };
  }
}
