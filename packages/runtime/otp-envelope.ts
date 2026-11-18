import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function deriveKey(otpHmacKey: string): Buffer {
  return createHmac('sha256', otpHmacKey).update('otp-delivery-envelope-v1').digest();
}

export function sealOtpEnvelope(otpHmacKey: string, paymentId: string, otp: string): Buffer {
  const key = deriveKey(otpHmacKey);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(paymentId, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(otp, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

export function openOtpEnvelope(
  otpHmacKey: string,
  paymentId: string,
  envelope: Uint8Array,
): string {
  const buffer = Buffer.from(envelope);
  if (buffer.length <= IV_LENGTH + TAG_LENGTH) {
    throw new Error('Malformed encrypted OTP envelope');
  }
  const iv = buffer.subarray(0, IV_LENGTH);
  const tag = buffer.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = buffer.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(otpHmacKey), iv);
  decipher.setAAD(Buffer.from(paymentId, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
