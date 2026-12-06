import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { ClearCustomerAccountsHandler } from '../../application/commands/clear-customer-accounts/clear-customer-accounts.handler';
import { ClearCustomerAccountsCommand } from '../../application/commands/clear-customer-accounts/clear-customer-accounts.command';
import { DeleteCustomerAccountCommand } from '../../application/commands/delete-customer-account/delete-customer-account.command';
import { CreateCustomerAccountHandler } from '../../application/commands/create-customer-account/create-customer-account.handler';
import { DeleteCustomerAccountHandler } from '../../application/commands/delete-customer-account/delete-customer-account.handler';
import { UpdateCustomerAccountHandler } from '../../application/commands/update-customer-account/update-customer-account.handler';
import { ListCustomerAccountsHandler } from '../../application/queries/list-customer-accounts/list-customer-accounts.handler';
import {
  createCustomerAccountSchema,
  customerIdParamSchema,
  updateCustomerAccountSchema,
  type CreateCustomerAccountDto,
  type UpdateCustomerAccountDto,
} from './dto/customer-admin.dto';

@Controller('api/admin/v1')
@UseGuards(AdminAuthGuard)
export class CustomerAdminController {
  constructor(
    private readonly queries: ListCustomerAccountsHandler,
    private readonly createHandler: CreateCustomerAccountHandler,
    private readonly updateHandler: UpdateCustomerAccountHandler,
    private readonly deleteHandler: DeleteCustomerAccountHandler,
    private readonly clearHandler: ClearCustomerAccountsHandler,
  ) {}

  @Get('accounts')
  async listAccounts() {
    return { items: await this.queries.execute() };
  }

  @Post('accounts')
  @HttpCode(201)
  async createAccount(
    @Body(new ZodValidationPipe(createCustomerAccountSchema, 'Invalid account details'))
    body: CreateCustomerAccountDto,
  ) {
    const result = await this.createHandler.execute(body);
    if (result.kind === 'username_taken') {
      throw apiError(409, 'USERNAME_TAKEN', 'Username is already registered');
    }
    return result.account;
  }

  @Patch('accounts/:customerId')
  async updateAccount(
    @Param('customerId', new ZodValidationPipe(customerIdParamSchema, 'Invalid customer ID'))
    customerId: string,
    @Body(new ZodValidationPipe(updateCustomerAccountSchema, 'Invalid account update fields'))
    body: UpdateCustomerAccountDto,
  ) {
    const result = await this.updateHandler.execute({ customerId, ...body });
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'not_found') {
      throw apiError(404, 'ACCOUNT_NOT_FOUND', 'Customer account not found');
    }
    return result.account;
  }

  @Delete('accounts/:customerId')
  @HttpCode(200)
  async deleteAccount(
    @Param('customerId', new ZodValidationPipe(customerIdParamSchema, 'Invalid customer ID'))
    customerId: string,
  ): Promise<{ success: boolean; customerId: string }> {
    const result = await this.deleteHandler.execute(new DeleteCustomerAccountCommand(customerId));
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'not_found') {
      throw apiError(404, 'ACCOUNT_NOT_FOUND', 'Customer account not found');
    }
    return { success: true, customerId };
  }

  @Delete('accounts')
  @HttpCode(200)
  async clearAllAccounts(): Promise<{ success: boolean; deletedCount: number }> {
    const result = await this.clearHandler.execute(new ClearCustomerAccountsCommand());
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    return { success: true, deletedCount: result.deletedCount };
  }
}
