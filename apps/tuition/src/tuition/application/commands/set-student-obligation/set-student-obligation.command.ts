export type SetStudentObligationInput = {
  mssv: string;
  amountVnd: string;
  expected: ObligationTarget | null;
};

export class SetStudentObligationCommand {
  constructor(readonly data: SetStudentObligationInput) {}
}
import type { ObligationTarget } from '../../ports/transactions/obligation-admin.unit-of-work.port';
