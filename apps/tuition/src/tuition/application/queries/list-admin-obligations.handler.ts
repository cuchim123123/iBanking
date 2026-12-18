import type { ObligationAdminReadPort } from '../ports/dao/obligation-admin-read.dao.port';

export class ListAdminObligationsHandler {
  constructor(private readonly reader: ObligationAdminReadPort) {}

  execute() {
    return this.reader.listStudentObligations();
  }
}
