import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';
import { bearerToken } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime/config';

const issuer = 'ibanking';
const audience = 'ibanking-web';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly jwt = new JwtService();

  constructor(@Inject(SERVICE_CONFIG) private readonly config: HistoryProjectionConfig) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    const token = bearerToken(authHeader);
    if (!token) {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }

    try {
      const payload: unknown = await this.jwt.verifyAsync(token, {
        secret: this.config.JWT_SECRET,
        issuer,
        audience,
        algorithms: ['HS256'],
      });

      const parsed = z
        .object({
          sub: z.uuid(),
          username: z.string().optional(),
          exp: z.number(),
        })
        .parse(payload);

      request.payerId = parsed.sub;
      request.user = { id: parsed.sub, username: parsed.username ?? '' };
      return true;
    } catch {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }
}
