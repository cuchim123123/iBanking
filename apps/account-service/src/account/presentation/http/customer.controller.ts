import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Optional,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { LoginHandler } from '../../application/commands/login/login.handler';
import {
  LOGIN_RATE_LIMITER_PORT,
  type LoginRateLimiterPort,
  type LoginRateLimitRequest,
} from '../../application/ports/account.ports';
import { CustomerQueries } from '../../application/queries/customer/customer.queries';
import { CurrentUser } from './current-user.decorator';
import { loginSchema, type LoginDto } from './dto/login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LoginRateLimiter } from './login-rate-limiter';

@Controller('api/v1')
export class CustomerController {
  private readonly rateLimiter: LoginRateLimiterPort;

  constructor(
    private readonly loginHandler: LoginHandler,
    private readonly customers: CustomerQueries,
    @Optional()
    @Inject(LOGIN_RATE_LIMITER_PORT)
    rateLimiter?: LoginRateLimiterPort,
  ) {
    this.rateLimiter = rateLimiter ?? new LoginRateLimiter();
  }

  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema, 'Enter a valid username and password'))
    body: LoginDto,
    @Req() req?: LoginRateLimitRequest,
  ) {
    let allowed: boolean;
    try {
      allowed = await this.rateLimiter.consumeAttempt(body.username, req);
    } catch {
      throw apiError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Authentication protection temporarily unavailable',
      );
    }
    if (!allowed) {
      throw apiError(429, 'RATE_LIMITED', 'Too many sign-in attempts. Try again later.');
    }
    const result = await this.loginHandler.execute(body);
    if (!result) throw apiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    await this.rateLimiter.clearAttempts(body.username, req);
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
