import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';
import { SERVICE_CONFIG, type AccountConfig } from '@ibanking/runtime/config';
import type { AccessToken, AuthenticationPort } from '../../application/ports/account.ports';

const issuer = 'ibanking';
const audience = 'ibanking-web';

@Injectable()
export class JwtAuthenticationAdapter implements AuthenticationPort {
  private readonly jwt = new JwtService();

  constructor(@Inject(SERVICE_CONFIG) private readonly config: AccountConfig) {}

  async issueAccessToken(customerId: string, username: string): Promise<AccessToken> {
    const accessToken = await this.jwt.signAsync(
      { username },
      {
        secret: this.config.JWT_SECRET,
        algorithm: 'HS256',
        issuer,
        audience,
        subject: customerId,
        expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      },
    );
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresInSeconds: this.config.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async verifyAccessToken(token: string): Promise<{ customerId: string; username: string }> {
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
    return {
      customerId: parsed.sub,
      username: parsed.username ?? '',
    };
  }
}
