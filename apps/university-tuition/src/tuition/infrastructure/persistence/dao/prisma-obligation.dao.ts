import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  LookupResult,
  ObligationReadPort,
} from '../../../application/ports/dao/obligation-read.dao.port';

@Injectable()
export class PrismaObligationDao implements ObligationReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async lookupObligation(obligationId: string): Promise<LookupResult> {
    const row = await this.prisma.obligation.findUnique({
      where: { id: obligationId },
      include: { student: true },
    });
    if (!row) {
      return { kind: 'missing', code: 'OBLIGATION_NOT_FOUND' };
    }
    return {
      kind: 'found',
      obligation: {
        studentId: row.student.mssv,
        fullName: row.student.fullName,
        obligationId: row.id,
        version: row.version,
        amountVnd: row.amountVnd.toString(),
        status: row.status as 'OPEN' | 'PAID',
      },
    };
  }

  async lookup(studentId: string): Promise<LookupResult> {
    const student = await this.prisma.student.findUnique({
      where: { mssv: studentId },
      include: { obligations: true },
    });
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
        studentId: student.mssv,
        fullName: student.fullName,
        obligationId: obligation.id,
        version: obligation.version,
        amountVnd: obligation.amountVnd.toString(),
        status: obligation.status as 'OPEN' | 'PAID',
      },
    };
  }
}
