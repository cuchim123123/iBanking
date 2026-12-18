import type { StudentListFilter, StudentReadPort } from '../ports/dao/student-read.dao.port';

export class ListStudentsHandler {
  constructor(private readonly reader: StudentReadPort) {}

  execute(filter: StudentListFilter = {}) {
    return this.reader.listStudents(filter);
  }
}
