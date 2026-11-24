import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const durabilityLabEnvSchema = z.object({
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(8082),
  ADMIN_API_TOKEN: z.string().trim().min(16).optional(),
  PAYMENT_DB_URL: z.string().url(),
  ACCOUNT_DB_URL: z.string().url(),
  LEDGER_DB_URL: z.string().url(),
  VERIFICATION_DB_URL: z.string().url(),
  NOTIFICATION_DB_URL: z.string().url(),
  RECONCILIATION_DB_URL: z.string().url(),
  TUITION_DB_URL: z.string().url().optional(),
  REDIS_URL: z.string().min(1).optional(),
  MONGO_READ_URI: z.string().min(1),
  MONGO_READ_DB_NAME: z.string().trim().min(1).default('banking_read'),
  TUITION_BASE_URL: z.string().url(),
  PAYMENT_SERVICE_BASE_URL: z.string().url(),
  GATEWAY_BASE_URL: z.string().url().default('http://gateway:80'),
  PARTNER_BANK_ID: z.string().trim().min(1).default('test-bank'),
  TUITION_CALLBACK_TOKEN: z.string().trim().min(16),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
});

export function loadDurabilityLabConfig(env = process.env) {
  return durabilityLabEnvSchema.parse(env);
}

export function verifyBearerToken(authHeader, expectedToken) {
  if (!expectedToken) {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_DISABLED',
      message: 'ADMIN_API_TOKEN is not configured',
    };
  }
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Missing Bearer admin token',
    };
  }
  const supplied = authHeader.slice('Bearer '.length).trim();
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Invalid admin token' };
  }
  return { ok: true };
}
