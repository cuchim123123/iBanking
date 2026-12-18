import type { ObligationAdminReadPort } from '../ports/dao/obligation-admin-read.dao.port';

export class InspectTuitionDurabilityHandler {
  constructor(private readonly reader: ObligationAdminReadPort) {}

  execute(paymentId?: string) {
    return this.reader.inspectDurability(paymentId);
  }
}
