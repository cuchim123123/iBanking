import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import type {
  AccessToken,
  AuthenticationPort,
  TokenVerifierPort,
} from '../../application/ports/authentication.port';
import type { PasswordHasherPort } from '../../application/ports/password-hasher.port';

const deriveKey = promisify(scrypt);
const encodedHash = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const issuer = 'ibanking';
const audience = 'ibanking-web';

@Injectable()
export class JwtAuthenticationAdapter
  implements AuthenticationPort, TokenVerifierPort, PasswordHasherPort
{
  private readonly jwt = new JwtService();

  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const derived = (await deriveKey(password, salt, 64)) as Buffer;
    return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
  }

  async verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
    const parts = encodedHash.exec(hash ?? '');
    const salt = parts ? Buffer.from(parts[1], 'hex') : Buffer.alloc(16);
    const expected = parts ? Buffer.from(parts[2], 'hex') : Buffer.alloc(64);
    const actual = (await deriveKey(password, salt, expected.length)) as Buffer;
    return timingSafeEqual(actual, expected) && parts !== null;
  }

  async issueAccessToken(customerId: string): Promise<AccessToken> {
    const accessToken = await this.jwt.signAsync(
      {},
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

  async verifyAccessToken(token: string): Promise<string> {
    const payload: unknown = await this.jwt.verifyAsync(token, {
      secret: this.config.JWT_SECRET,
      issuer,
      audience,
      algorithms: ['HS256'],
    });
    return z.object({ sub: z.uuid(), exp: z.number() }).parse(payload).sub;
  }
}
