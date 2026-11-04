import { z } from 'zod';

export const serviceSchema = z.object({
  PARTNER_BANK_ID: z.string().regex(/^[A-Za-z0-9_-]+$/),
  UNIVERSITY_CALLBACK_TOKEN: z.string().min(32).regex(/^[A-Za-z0-9._~-]+$/),
  WORK_POLL_MS: z.coerce.number().int().min(10).max(60_000),
  WORK_LEASE_MS: z.coerce.number().int().positive(),
  WORK_ATTEMPT_LIMIT: z.coerce.number().int().positive(),
  WORK_INQUIRY_MS: z.coerce.number().int().positive(),
  WORK_MAX_RETRY_AFTER_MS: z.coerce.number().int().min(1000).max(900_000).default(60_000),
  BANK_PARTNER_TOKEN: z.string().min(32).regex(/^[A-Za-z0-9._~-]+$/),
  PORT: z.coerce.number().int().min(1).max(65_535),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().positive(),
});

const bankingSchema = serviceSchema.extend({
  UNIVERSITY_WINDOW_SECONDS: z.coerce.number().int().positive(),
  OTP_HMAC_KEY: z.string().min(32),
  OTP_TTL_SECONDS: z.coerce.number().int().min(1).max(300),
  OTP_ATTEMPT_LIMIT: z.coerce.number().int().min(1).max(10),
  OTP_ISSUANCE_LIMIT: z.coerce.number().int().positive(),
  OTP_ISSUANCE_WINDOW_SECONDS: z.coerce.number().int().positive(),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535),
  SMTP_TIMEOUT_MS: z.coerce.number().int().positive(),
  SMTP_FROM: z.email(),
  JWT_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive(),
  UNIVERSITY_BASE_URL: z.url({ protocol: /^https?$/ }),
  UNIVERSITY_TIMEOUT_MS: z.coerce.number().int().positive(),
});

const universitySchema = serviceSchema.extend({
  BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
  PARTNER_HTTP_TIMEOUT_MS: z.coerce.number().int().positive(),
  UNIVERSITY_MAX_WINDOW_SECONDS: z.coerce.number().int().positive(),
});

export type UniversityConfig = z.infer<typeof universitySchema>;
export type ServiceConfig = z.infer<typeof serviceSchema>;
export type BankingConfig = z.infer<typeof bankingSchema>;

export const SERVICE_CONFIG = Symbol('SERVICE_CONFIG');

export function loadConfig(role: 'banking', env?: NodeJS.ProcessEnv): BankingConfig;
export function loadConfig(role: 'university', env?: NodeJS.ProcessEnv): UniversityConfig;
export function loadConfig(role: 'banking' | 'university', env = process.env) {
  const schema = role === 'banking' ? bankingSchema : universitySchema;
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(`Invalid ${role} configuration fields: ${fields.join(', ')}`);
  }
  return result.data;
}
