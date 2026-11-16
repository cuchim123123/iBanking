export type SetStudentObligationInput = {
  mssv: string;
  amountVnd: string;
};

export class SetStudentObligationCommand {
  constructor(readonly data: SetStudentObligationInput) {}
}
