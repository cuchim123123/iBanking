import type { CustomerAdminUnitOfWork } from '../../ports/customer-admin.port';
import type { DeleteCustomerAccountCommand } from './delete-customer-account.command';

export type DeleteCustomerAccountResult = { kind: 'deleted' } | { kind: 'not_found' };

export class DeleteCustomerAccountHandler {
  constructor(private readonly uow: CustomerAdminUnitOfWork) {}

  async execute(command: DeleteCustomerAccountCommand): Promise<DeleteCustomerAccountResult> {
    const deleted = await this.uow.deleteCustomerAccount(command.customerId);
    if (!deleted) {
      return { kind: 'not_found' };
    }
    return { kind: 'deleted' };
  }
}
