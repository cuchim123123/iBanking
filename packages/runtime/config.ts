import { z } from 'zod';

export const baseServiceSchema = z.object({
  PARTNER_BANK_ID: z.string().regex(/^[A-Za-z0-9_-]+$/),
  BANK_PARTNER_TOKEN: z
    .string()
    .min(32)
    .regex(/^[A-Za-z0-9._~-]+$/),
  PORT: z.coerce.number().int().min(1).max(65_535),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().positive(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  PRISMA_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
  ADMIN_API_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .min(32)
      .regex(/^[A-Za-z0-9._~-]+$/)
      .optional(),
  ),
});

export const workerServiceSchema = baseServiceSchema.extend({
  TUITION_CALLBACK_TOKEN: z
    .string()
    .min(32)
    .regex(/^[A-Za-z0-9._~-]+$/),
  WORK_POLL_MS: z.coerce.number().int().min(10).max(60_000),
  WORK_LEASE_MS: z.coerce.number().int().positive(),
  WORK_ATTEMPT_LIMIT: z.coerce.number().int().positive(),
  WORK_INQUIRY_MS: z.coerce.number().int().positive(),
  WORK_MAX_RETRY_AFTER_MS: z.coerce.number().int().min(1000).max(900_000).default(60_000),
});

export const serviceSchema = workerServiceSchema;

const bankingSchema = workerServiceSchema
  .extend({
    TUITION_WINDOW_SECONDS: z.coerce.number().int().positive(),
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
    TUITION_BASE_URL: z.url({ protocol: /^https?$/ }),
    TUITION_TIMEOUT_MS: z.coerce.number().int().positive(),
    MONGO_READ_URI: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^mongodb(\+srv)?:\/\//)
        .optional(),
    ),
    MONGO_READ_DB_NAME: z.string().trim().min(1).default('banking_read'),
    WORK_SWEEP_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
    SETTLEMENT_TRANSPORT_MODE: z.enum(['pg', 'kafka']).default('pg'),
    KAFKA_BROKERS: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().min(1).optional(),
    ),
    KAFKA_CLIENT_ID: z.string().min(1).default('ibanking-banking'),
    BANKING_WORKERS_MODE: z.enum(['inline', 'external']).default('inline'),
    EMAIL_TRANSPORT_MODE: z.enum(['legacy', 'kafka']).default('legacy'),
    READ_MODEL_MODE: z.enum(['write', 'shadow', 'read_with_watermark_fallback']).default('write'),
    EMAIL_RETRY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    EMAIL_RETRY_15S_MS: z.coerce.number().int().positive().default(15_000),
    EMAIL_RETRY_60S_MS: z.coerce.number().int().positive().default(60_000),
    SSE_ENABLED: z
      .preprocess((value) => {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string') {
          const normalized = value.trim().toLowerCase();
          if (normalized === 'true' || normalized === '1') return true;
          if (normalized === 'false' || normalized === '0') return false;
        }
        return value;
      }, z.boolean())
      .default(true),
    SSE_HEARTBEAT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
    SSE_MAX_CONNECTIONS_PER_PAYER: z.coerce.number().int().min(1).max(50).default(8),
    SSE_MAX_TOTAL_CONNECTIONS: z.coerce.number().int().min(10).max(50_000).default(2_000),
    SSE_CATCHUP_LIMIT: z.coerce.number().int().min(1).max(200).default(50),
    BANKING_INSTANCE_ID: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().trim().min(1).max(128).optional(),
    ),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.READ_MODEL_MODE !== 'write' && !cfg.MONGO_READ_URI) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGO_READ_URI'],
        message: 'MONGO_READ_URI is required when READ_MODEL_MODE is not write',
      });
    }
    if (
      (cfg.EMAIL_TRANSPORT_MODE === 'kafka' || cfg.SETTLEMENT_TRANSPORT_MODE === 'kafka') &&
      parseKafkaBrokers(cfg.KAFKA_BROKERS).length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['KAFKA_BROKERS'],
        message:
          'KAFKA_BROKERS is required when EMAIL_TRANSPORT_MODE or SETTLEMENT_TRANSPORT_MODE is kafka',
      });
    }
  });

export function parseKafkaBrokers(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const tuitionSchema = workerServiceSchema.extend({
  BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
  PARTNER_HTTP_TIMEOUT_MS: z.coerce.number().int().positive(),
  TUITION_MAX_WINDOW_SECONDS: z.coerce.number().int().positive(),
  STUDENT_BASE_URL: z.url({ protocol: /^https?$/ }),
  STUDENT_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
  STUDENT_SYNC_ENABLED: z
    .preprocess((value) => {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
      }
      return value;
    }, z.boolean())
    .default(true),
  STUDENT_SYNC_INTERVAL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(300_000),
});

const studentSchema = baseServiceSchema.extend({
  TUITION_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.url({ protocol: /^https?$/ }).optional(),
  ),
  TUITION_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
});

export type TuitionConfig = z.infer<typeof tuitionSchema>;
export type StudentConfig = z.infer<typeof studentSchema>;
export type WorkerServiceConfig = z.infer<typeof workerServiceSchema>;
export type ServiceConfig = z.infer<typeof baseServiceSchema>;
export type BankingConfig = z.infer<typeof bankingSchema>;

export const SERVICE_CONFIG = Symbol('SERVICE_CONFIG');

export function loadConfig(role: 'banking', env?: NodeJS.ProcessEnv): BankingConfig;
export function loadConfig(role: 'tuition', env?: NodeJS.ProcessEnv): TuitionConfig;
export function loadConfig(role: 'student', env?: NodeJS.ProcessEnv): StudentConfig;
export function loadConfig(role: 'banking' | 'tuition' | 'student', env = process.env) {
  const schema =
    role === 'banking' ? bankingSchema : role === 'tuition' ? tuitionSchema : studentSchema;
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(`Invalid ${role} configuration fields: ${fields.join(', ')}`);
  }
  return result.data;
}
