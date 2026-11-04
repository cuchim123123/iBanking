import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { LoginCommand } from '../../application/commands/login/login.command';
import { LoginHandler } from '../../application/commands/login/login.handler';
import { CustomerQueries } from '../../application/queries/customer.queries';
import { Authentication } from '../../infrastructure/authentication';
import { authenticatedPayer } from './payer';

const loginSchema = z.strictObject({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
});

@Controller('api/v1')
export class CustomerController {
  constructor(
    private readonly loginHandler: LoginHandler,
    private readonly customers: CustomerQueries,
    private readonly auth: Authentication,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown) {
    const input = loginSchema.safeParse(body);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid username and password');
    const result = await this.loginHandler.execute(new LoginCommand(input.data));
    if (!result) throw apiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    return result;
  }

  @Get('me')
  async profile(@Headers('authorization') authorization?: string) {
    const result = await this.customers.profile(await authenticatedPayer(this.auth, authorization));
    if (!result) throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    return result;
  }

  @Get('wallet')
  async balance(@Headers('authorization') authorization?: string) {
    const result = await this.customers.balance(await authenticatedPayer(this.auth, authorization));
    if (!result) throw apiError(404, 'WALLET_NOT_FOUND', 'Wallet not found');
    return result;
  }

}
