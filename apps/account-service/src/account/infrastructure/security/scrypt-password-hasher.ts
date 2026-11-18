import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PasswordHasherPort } from '../../application/ports/account.ports';

const deriveKey = promisify(scrypt);
const encodedHash = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;

export class ScryptPasswordHasher implements PasswordHasherPort {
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
}
