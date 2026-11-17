import type {
  ObligationAdminReadPort,
  ObligationAdminView,
  TuitionDurabilityRow,
} from '../ports/dao/obligation-admin-read.dao.port';

export class ObligationAdminHandler {
  constructor(private readonly reader: ObligationAdminReadPort) {}

  list(): Promise<ObligationAdminView[]> {
    return this.reader.listStudentObligations();
  }

  async inspectDurability(paymentId?: string): Promise<TuitionDurabilityRow[]> {
    if (!this.reader.inspectDurability) {
      return [];
    }
    return this.reader.inspectDurability(paymentId);
  }
}
