import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { bearerToken } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { Authentication } from '../../infrastructure/authentication';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly auth: Authentication) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    const token = bearerToken(authHeader);
    if (!token) {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
    try {
      const payerId = await this.auth.verifyAccessToken(token);
      request.payerId = payerId;
      request.user = { id: payerId };
      return true;
    } catch {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }
}
