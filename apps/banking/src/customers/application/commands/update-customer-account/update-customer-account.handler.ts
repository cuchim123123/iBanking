import type { CustomerAccountSummary } from '../../../domain/customer-wallet';
import type { CustomerAdminUnitOfWork } from '../../ports/customer-admin.port';
import type { UpdateCustomerAccountCommand } from './update-customer-account.command';

export type UpdateCustomerAccountResult =
  { kind: 'updated'; account: CustomerAccountSummary } | { kind: 'not_found' };

export class UpdateCustomerAccountHandler {
  constructor(private readonly uow: CustomerAdminUnitOfWork) {}

  async execute({ data }: UpdateCustomerAccountCommand): Promise<UpdateCustomerAccountResult> {
    const updated = await this.uow.updateCustomerAccount(data.customerId, (account) => {
      if (data.fullName !== undefined || data.phone !== undefined || data.email !== undefined) {
        account.updateProfile({
          fullName: data.fullName,
          phone: data.phone,
          email: data.email,
        });
      }
      if (data.postedBalanceVnd !== undefined) {
        account.setPostedBalance(data.postedBalanceVnd);
      }
    });

    if (!updated) {
      return { kind: 'not_found' };
    }
    return { kind: 'updated', account: updated };
  }
}
