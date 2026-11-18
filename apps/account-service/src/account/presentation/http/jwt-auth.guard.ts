import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { bearerToken } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import {
  AUTHENTICATION_PORT,
  type AuthenticationPort,
} from '../../application/ports/account.ports';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(@Inject(AUTHENTICATION_PORT) private readonly auth: AuthenticationPort) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    const token = bearerToken(authHeader);
    if (!token) {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
    try {
      const verified = await this.auth.verifyAccessToken(token);
      request.payerId = verified.customerId;
      request.user = { id: verified.customerId, username: verified.username };
      return true;
    } catch {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }
}
