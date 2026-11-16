export type CreateCustomerAccountInput = {
  username: string;
  password: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd?: string;
};

export class CreateCustomerAccountCommand {
  constructor(readonly data: CreateCustomerAccountInput) {}
}
