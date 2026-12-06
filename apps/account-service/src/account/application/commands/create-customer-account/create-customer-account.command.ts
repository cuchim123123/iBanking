export interface CreateCustomerAccountCommand {
  username: string;
  password?: string;
  passwordHash?: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd?: bigint | string | number;
}
