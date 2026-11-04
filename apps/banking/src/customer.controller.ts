import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { apiError } from '../../../packages/runtime/http-errors';
import { studentIdSchema } from '../../../packages/runtime/tuition-contract';
import { CustomerQueries, LoginHandler } from './application/customer';
import { TuitionQueryHandler } from './application/tuition';
import { Authentication } from './infrastructure/authentication';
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
    private readonly tuition: TuitionQueryHandler,
    private readonly auth: Authentication,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown) {
    const input = loginSchema.safeParse(body);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid username and password');
    const result = await this.loginHandler.execute(input.data.username, input.data.password);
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

  @Get('students/:studentId/tuition')
  async lookup(@Param('studentId') studentId: string, @Headers('authorization') authorization?: string) {
    await authenticatedPayer(this.auth, authorization);
    const input = studentIdSchema.safeParse(studentId);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid student ID');
    const result = await this.tuition.execute(input.data);
    if (result.kind === 'unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup is temporarily unavailable');
    }
    if (result.kind === 'missing') throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.tuition;
  }

}
