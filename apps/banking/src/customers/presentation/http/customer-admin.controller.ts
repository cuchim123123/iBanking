import { Body, Controller, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { CreateCustomerAccountCommand } from '../../application/commands/create-customer-account/create-customer-account.command';
import { CreateCustomerAccountHandler } from '../../application/commands/create-customer-account/create-customer-account.handler';
import { UpdateCustomerAccountCommand } from '../../application/commands/update-customer-account/update-customer-account.command';
import { UpdateCustomerAccountHandler } from '../../application/commands/update-customer-account/update-customer-account.handler';
import { CustomerAdminQueries } from '../../application/queries/customer-admin.queries';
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
    private readonly queries: CustomerAdminQueries,
    private readonly createHandler: CreateCustomerAccountHandler,
    private readonly updateHandler: UpdateCustomerAccountHandler,
  ) {}

  @Get('accounts')
  async listAccounts() {
    return { items: await this.queries.listAccounts() };
  }

  @Post('accounts')
  @HttpCode(201)
  async createAccount(
    @Body(new ZodValidationPipe(createCustomerAccountSchema, 'Invalid account details'))
    body: CreateCustomerAccountDto,
  ) {
    const result = await this.createHandler.execute(new CreateCustomerAccountCommand(body));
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
    const result = await this.updateHandler.execute(
      new UpdateCustomerAccountCommand({ customerId, ...body }),
    );
    if (result.kind === 'not_found') {
      throw apiError(404, 'ACCOUNT_NOT_FOUND', 'Customer account not found');
    }
    return result.account;
  }
}
