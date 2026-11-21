import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { LoginHandler } from '../../application/commands/login/login.handler';
import { CustomerQueries } from '../../application/queries/customer/customer.queries';
import { CurrentUser } from './current-user.decorator';
import { loginSchema, type LoginDto } from './dto/login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';

interface LoginRequestLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
const MAX_RATE_LIMIT_KEYS = 2_000;

@Controller('api/v1')
export class CustomerController {
  private readonly loginAttempts = new Map<string, number[]>();

  constructor(
    private readonly loginHandler: LoginHandler,
    private readonly customers: CustomerQueries,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema, 'Enter a valid username and password'))
    body: LoginDto,
    @Req() req?: LoginRequestLike,
  ) {
    this.enforceLoginRateLimit(body.username, req);
    const result = await this.loginHandler.execute(body);
    if (!result) throw apiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    this.clearLoginAttempts(body.username, req);
    return result;
  }

  private resolveClientIp(req?: LoginRequestLike): string {
    const forwarded = req?.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      return forwarded.split(',')[0]!.trim();
    }
    return req?.ip ?? 'unknown';
  }

  private rateLimitKeys(username: string, req?: LoginRequestLike): string[] {
    const normalizedUser = username.trim().toLowerCase();
    const clientIp = this.resolveClientIp(req);
    return [`user:${normalizedUser}`, `ip-user:${clientIp}:${normalizedUser}`];
  }

  private enforceLoginRateLimit(username: string, req?: LoginRequestLike): void {
    const now = Date.now();
    for (const key of this.rateLimitKeys(username, req)) {
      const timestamps = (this.loginAttempts.get(key) ?? []).filter(
        (ts) => now - ts < LOGIN_WINDOW_MS,
      );
      if (timestamps.length >= LOGIN_MAX_ATTEMPTS) {
        this.loginAttempts.set(key, timestamps);
        throw apiError(429, 'RATE_LIMITED', 'Too many sign-in attempts. Try again later.');
      }
      timestamps.push(now);
      if (!this.loginAttempts.has(key) && this.loginAttempts.size >= MAX_RATE_LIMIT_KEYS) {
        const oldestKey = this.loginAttempts.keys().next().value;
        if (oldestKey !== undefined) {
          this.loginAttempts.delete(oldestKey);
        }
      }
      this.loginAttempts.set(key, timestamps);
    }
  }

  private clearLoginAttempts(username: string, req?: LoginRequestLike): void {
    for (const key of this.rateLimitKeys(username, req)) {
      this.loginAttempts.delete(key);
    }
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
