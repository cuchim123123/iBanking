export type UpdateCustomerAccountInput = {
  customerId: string;
  fullName?: string;
  phone?: string;
  email?: string;
  postedBalanceVnd?: string;
};

export class UpdateCustomerAccountCommand {
  constructor(readonly data: UpdateCustomerAccountInput) {}
}
