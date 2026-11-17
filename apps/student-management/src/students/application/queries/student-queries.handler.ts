import type { StudentProfile } from '@ibanking/contracts/student';
import { StudentId } from '../../domain/student-id';
import type { StudentListFilter, StudentReadPort } from '../ports/dao/student-read.dao.port';

export class StudentQueryHandler {
  constructor(private readonly reader: StudentReadPort) {}

  findByMssv(mssv: string): Promise<StudentProfile | null> {
    return this.reader.findByMssv(StudentId.from(mssv));
  }

  listStudents(filter?: StudentListFilter): Promise<StudentProfile[]> {
    return this.reader.listStudents(filter);
  }
}
