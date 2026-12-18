import { StudentId } from '../../domain/student-id';
import type { StudentReadPort } from '../ports/dao/student-read.dao.port';

export class FindStudentHandler {
  constructor(private readonly reader: StudentReadPort) {}

  execute(mssv: string) {
    return this.reader.findByMssv(StudentId.from(mssv));
  }
}
