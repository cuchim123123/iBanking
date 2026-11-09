import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { LoginCommand } from '../../application/commands/login/login.command';
import { LoginHandler } from '../../application/commands/login/login.handler';
import { CustomerQueries } from '../../application/queries/customer.queries';
import { CurrentUser } from './current-user.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';

const loginSchema = z.strictObject({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
});

type LoginDto = z.infer<typeof loginSchema>;

@Controller('api/v1')
export class CustomerController {
  constructor(
    private readonly loginHandler: LoginHandler,
    private readonly customers: CustomerQueries,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema, 'Enter a valid username and password'))
    body: LoginDto,
  ) {
    const result = await this.loginHandler.execute(new LoginCommand(body));
    if (!result) throw apiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    return result;
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async profile(@CurrentUser() payerId: string) {
    const result = await this.customers.profile(payerId);
    if (!result) throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    return result;
  }

  @Get('wallet')
  @UseGuards(JwtAuthGuard)
  async balance(@CurrentUser() payerId: string) {
    const result = await this.customers.balance(payerId);
    if (!result) throw apiError(404, 'WALLET_NOT_FOUND', 'Wallet not found');
    return result;
  }
}
