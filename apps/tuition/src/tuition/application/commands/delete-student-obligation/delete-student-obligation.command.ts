import type { ObligationTarget } from '../../ports/transactions/obligation-admin.unit-of-work.port';

export class DeleteStudentObligationCommand {
  constructor(
    readonly mssv: string,
    readonly expected: ObligationTarget,
  ) {}
}
