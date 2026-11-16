import type {
  ObligationAdminReadPort,
  ObligationAdminView,
} from '../ports/dao/obligation-admin-read.dao.port';

export class ObligationAdminHandler {
  constructor(private readonly reader: ObligationAdminReadPort) {}

  list(): Promise<ObligationAdminView[]> {
    return this.reader.listStudentObligations();
  }
}
