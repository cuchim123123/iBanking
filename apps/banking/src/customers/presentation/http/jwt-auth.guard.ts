import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { bearerToken } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import {
  TOKEN_VERIFIER_PORT,
  type TokenVerifierPort,
} from '../../application/ports/authentication.port';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(@Inject(TOKEN_VERIFIER_PORT) private readonly tokens: TokenVerifierPort) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    const token = bearerToken(authHeader);
    if (!token) {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
    try {
      const payerId = await this.tokens.verifyAccessToken(token);
      request.payerId = payerId;
      request.user = { id: payerId };
      return true;
    } catch {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }
}
