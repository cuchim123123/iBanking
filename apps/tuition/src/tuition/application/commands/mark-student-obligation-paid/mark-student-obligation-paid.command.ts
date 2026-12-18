import type { ObligationTarget } from '../../ports/transactions/obligation-admin.unit-of-work.port';

export class MarkStudentObligationPaidCommand {
  constructor(readonly data: { mssv: string; expected: ObligationTarget }) {}
}
