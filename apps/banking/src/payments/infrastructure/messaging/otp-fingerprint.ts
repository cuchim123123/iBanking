import { createHmac } from 'node:crypto';

export function otpFingerprint(key: string, scope: 'code' | 'verify', ...parts: string[]): Buffer {
  return createHmac('sha256', key)
    .update(JSON.stringify([scope, ...parts]))
    .digest();
}
