import type { CustomerAccount, CustomerAccountSummary } from '../../domain/customer-wallet';

export const CUSTOMER_ADMIN_READ_PORT = Symbol('CUSTOMER_ADMIN_READ_PORT');
export const CUSTOMER_ADMIN_UOW_PORT = Symbol('CUSTOMER_ADMIN_UOW_PORT');

export interface CustomerAdminReadPort {
  listCustomerAccounts(): Promise<CustomerAccountSummary[]>;
}

export interface CustomerAdminUnitOfWork {
  createCustomerAccount(params: {
    account: CustomerAccount;
    passwordHash: string;
  }): Promise<'created' | 'username_taken'>;

  updateCustomerAccount(
    customerId: string,
    mutate: (account: CustomerAccount) => void,
  ): Promise<CustomerAccountSummary | null>;

  deleteCustomerAccount(customerId: string): Promise<boolean>;

  clearAllCustomerAccounts(): Promise<number>;
}
