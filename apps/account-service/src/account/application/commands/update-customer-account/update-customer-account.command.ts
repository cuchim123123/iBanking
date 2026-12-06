export interface UpdateCustomerAccountCommand {
  customerId: string;
  fullName?: string;
  phone?: string;
  email?: string;
  postedBalanceVnd?: bigint | string | number;
}
