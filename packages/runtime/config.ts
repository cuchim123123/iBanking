import { z } from 'zod';

const optionalAdminApiTokenSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z
    .string()
    .min(32)
    .regex(/^[A-Za-z0-9._~-]+$/)
    .optional(),
);

const booleanEnvSchema = (defaultValue: boolean) =>
  z
    .preprocess((value) => {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
      }
      return value;
    }, z.boolean())
    .default(defaultValue);

const pgPoolDefaults = {
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  PRISMA_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
};

const redisUrlSchema = z.string().regex(/^rediss?:\/\/.+/);

const redisPoolDefaults = {
  REDIS_URL: redisUrlSchema,
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
  REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(50).max(30_000).default(1_500),
  REDIS_MAX_RETRIES_PER_REQUEST: z.coerce.number().int().min(0).max(5).default(1),
  REDIS_RETRY_BASE_MS: z.coerce.number().int().min(20).max(2_000).default(100),
  REDIS_RETRY_MAX_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
};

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
  ADMIN_API_TOKEN: optionalAdminApiTokenSchema,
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
    SSE_ENABLED: booleanEnvSchema(true),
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
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FIXTURE_ADMIN_ENABLED: booleanEnvSchema(false),
  BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
  PARTNER_HTTP_TIMEOUT_MS: z.coerce.number().int().positive(),
  TUITION_MAX_WINDOW_SECONDS: z.coerce.number().int().positive(),
  STUDENT_BASE_URL: z.url({ protocol: /^https?$/ }),
  STUDENT_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
  STUDENT_SYNC_ENABLED: booleanEnvSchema(true),
  STUDENT_SYNC_INTERVAL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(300_000),
});

const studentSchema = baseServiceSchema.extend({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FIXTURE_ADMIN_ENABLED: booleanEnvSchema(false),
  TUITION_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.url({ protocol: /^https?$/ }).optional(),
  ),
  TUITION_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
});

const outboxPrunerDefaults = {
  OUTBOX_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  OUTBOX_PRUNE_INTERVAL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(600_000),
  OUTBOX_PRUNE_BATCH_SIZE: z.coerce.number().int().min(1).max(5_000).default(500),
};

const verificationSchema = z.object({
  ...pgPoolDefaults,
  ...redisPoolDefaults,
  ...outboxPrunerDefaults,
  GRPC_PORT: z.coerce.number().int().min(1).max(65_535).default(50052),
  GRPC_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3108),
  OTP_HMAC_KEY: z.string().min(32),
  OTP_TTL_SECONDS: z.coerce.number().int().min(1).max(300).default(300),
  OTP_ATTEMPT_LIMIT: z.coerce.number().int().min(1).max(10).default(5),
  OTP_CLAIM_LEASE_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  OTP_VERIFY_LEASE_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  KAFKA_BROKERS: z.string().optional(),
  KAFKA_CLIENT_ID: z.string().default('ibanking-verification-service'),
});

const notificationSchema = z.object({
  ...pgPoolDefaults,
  ...outboxPrunerDefaults,
  KAFKA_BROKERS: z.string().default('localhost:9092'),
  KAFKA_CLIENT_ID: z.string().default('notification-service'),
  EMAIL_TRANSPORT_MODE: z.enum(['kafka', 'direct', 'log']).default('kafka'),
  EMAIL_DELIVERY_LEASE_MS: z.coerce.number().int().min(1000).default(30_000),
  EMAIL_RETRY_15S_MS: z.coerce.number().int().positive().default(15_000),
  EMAIL_RETRY_60S_MS: z.coerce.number().int().positive().default(60_000),
  EMAIL_RETRY_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
  SMTP_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  SMTP_FROM: z.string().email().default('no-reply@ibanking.local'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  VERIFICATION_SERVICE_GRPC: z.string().default('localhost:50052'),
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3110),
});

const ledgerSchema = z.object({
  ...pgPoolDefaults,
  ...outboxPrunerDefaults,
  GRPC_PORT: z.coerce.number().int().min(1).max(65_535).default(50054),
  GRPC_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3109),
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  KAFKA_BROKERS: z.string().optional(),
  KAFKA_CLIENT_ID: z.string().default('ledger-service'),
});

const accountSchema = z.object({
  FIXTURE_ADMIN_ENABLED: booleanEnvSchema(false),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ...pgPoolDefaults,
  ...redisPoolDefaults,
  ...outboxPrunerDefaults,
  GRPC_PORT: z.coerce.number().int().min(1).max(65_535).default(50051),
  GRPC_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3105),
  JWT_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
  ADMIN_API_TOKEN: optionalAdminApiTokenSchema,
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  KAFKA_BROKERS: z.string().optional(),
  KAFKA_CLIENT_ID: z.string().default('account-service'),
});

const paymentSchema = workerServiceSchema.extend({
  ...redisPoolDefaults,
  ...outboxPrunerDefaults,
  PORT: z.coerce.number().int().min(1).max(65_535).default(3101),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  WORK_POLL_MS: z.coerce.number().int().min(10).max(60_000).default(200),
  WORK_LEASE_MS: z.coerce.number().int().positive().default(30000),
  WORK_ATTEMPT_LIMIT: z.coerce.number().int().positive().default(20),
  WORK_INQUIRY_MS: z.coerce.number().int().positive().default(500),
  TUITION_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
  TUITION_BASE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3102'),
  TUITION_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  TUITION_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(64).default(16),
  ACCOUNT_SERVICE_GRPC: z.string().default('localhost:50051'),
  VERIFICATION_SERVICE_GRPC: z.string().default('localhost:50052'),
  LEDGER_SERVICE_GRPC: z.string().default('localhost:50054'),
  SAGA_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(2000),
  SAGA_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(8),
  SAGA_UNIVERSITY_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  PAYMENT_VERIFY_LEASE_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  SAGA_LEASE_SECONDS: z.coerce.number().int().min(2).max(120).default(30),
  SAGA_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(20),
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3101),
  GRPC_PORT: z.coerce.number().int().min(1).max(65_535).default(50053),
  GRPC_HOST: z.string().default('0.0.0.0'),
  JWT_SECRET: z.string().min(32),
  OTP_HMAC_KEY: z.string().min(32),
  OTP_TTL_SECONDS: z.coerce.number().int().min(1).max(300).default(300),
  OTP_ISSUANCE_LIMIT: z.coerce.number().int().positive().default(3),
  OTP_ISSUANCE_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  ACCEPTED_TERMS_VERSION: z.string().default('2026.1'),
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  KAFKA_BROKERS: z.string().optional(),
  KAFKA_CLIENT_ID: z.string().default('payment-service'),
});

const historyProjectionSchema = z.object({
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3106),
  MONGO_READ_URI: z.string().default('mongodb://localhost:27017/banking_read?replicaSet=rs0'),
  MONGO_READ_DB_NAME: z.string().trim().min(1).default('banking_read'),
  ACCOUNT_SERVICE_GRPC: z.string().default('localhost:50051'),
  PAYMENT_SERVICE_GRPC: z.string().default('localhost:50053'),
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  ACCOUNT_DATABASE_URL: z.string().min(1).optional(),
  PAYMENT_DATABASE_URL: z.string().min(1).optional(),
  LEDGER_DATABASE_URL: z.string().min(1).optional(),
  NOTIFICATION_DATABASE_URL: z.string().min(1).optional(),
  TUITION_BASE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3102'),
  TUITION_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  BANK_PARTNER_TOKEN: z.string().min(32).optional(),
  JWT_SECRET: z.string().min(32),
  KAFKA_BROKERS: z.preprocess(
    (val) => (val === '' ? undefined : val),
    z.string().default('localhost:9092'),
  ),
  KAFKA_CLIENT_ID: z.string().default('ibanking-history-projection'),
  READ_MODEL_MODE: z
    .enum(['write', 'shadow', 'read_with_watermark_fallback'])
    .default('read_with_watermark_fallback'),
  SSE_ENABLED: booleanEnvSchema(true),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  SSE_MAX_CONNECTIONS_PER_PAYER: z.coerce.number().int().min(1).max(50).default(8),
  SSE_MAX_TOTAL_CONNECTIONS: z.coerce.number().int().min(1).max(50000).default(2000),
  SSE_CATCHUP_LIMIT: z.coerce.number().int().min(1).max(200).default(50),
});

const reconciliationSchema = z.object({
  ...pgPoolDefaults,
  HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3107),
  TUITION_BASE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3102'),
  TUITION_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  PARTNER_BANK_ID: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('test-bank'),
  BANK_PARTNER_TOKEN: z.string().min(32),
  PAYMENT_SERVICE_GRPC: z.string().default('localhost:50053'),
  ACCOUNT_SERVICE_GRPC: z.string().default('localhost:50051'),
  LEDGER_SERVICE_GRPC: z.string().default('localhost:50054'),
  RECONCILIATION_OPERATOR_TOKEN: z.preprocess(
    (input) => (input === '' ? undefined : input),
    z.string().min(32).optional(),
  ),
  RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(500).max(600_000).default(10_000),
  ACCOUNTING_LAG_THRESHOLD_SECONDS: z.coerce.number().int().positive().default(60),
  ORPHAN_HOLD_THRESHOLD_MINUTES: z.coerce.number().int().positive().default(20),
  ADMIN_API_TOKEN: optionalAdminApiTokenSchema,
  INTERNAL_GRPC_TOKEN: z.string().min(32).optional(),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export type TuitionConfig = z.infer<typeof tuitionSchema>;
export type StudentConfig = z.infer<typeof studentSchema>;
export type VerificationConfig = z.infer<typeof verificationSchema>;
export type NotificationConfig = z.infer<typeof notificationSchema>;
export type LedgerConfig = z.infer<typeof ledgerSchema>;
export type AccountConfig = z.infer<typeof accountSchema>;
export type PaymentConfig = z.infer<typeof paymentSchema>;
export type HistoryProjectionConfig = z.infer<typeof historyProjectionSchema>;
export type ReconciliationConfig = z.infer<typeof reconciliationSchema>;
export type WorkerServiceConfig = z.infer<typeof workerServiceSchema>;
export type ServiceConfig = z.infer<typeof baseServiceSchema>;
export type BankingConfig = z.infer<typeof bankingSchema>;

export const SERVICE_CONFIG = Symbol('SERVICE_CONFIG');

export function loadConfig(role: 'banking', env?: NodeJS.ProcessEnv): BankingConfig;
export function loadConfig(role: 'tuition', env?: NodeJS.ProcessEnv): TuitionConfig;
export function loadConfig(role: 'student', env?: NodeJS.ProcessEnv): StudentConfig;
export function loadConfig(role: 'verification', env?: NodeJS.ProcessEnv): VerificationConfig;
export function loadConfig(role: 'notification', env?: NodeJS.ProcessEnv): NotificationConfig;
export function loadConfig(role: 'ledger', env?: NodeJS.ProcessEnv): LedgerConfig;
export function loadConfig(role: 'account', env?: NodeJS.ProcessEnv): AccountConfig;
export function loadConfig(role: 'payment', env?: NodeJS.ProcessEnv): PaymentConfig;
export function loadConfig(
  role: 'history-projection',
  env?: NodeJS.ProcessEnv,
): HistoryProjectionConfig;
export function loadConfig(role: 'reconciliation', env?: NodeJS.ProcessEnv): ReconciliationConfig;
export function loadConfig(
  role:
    | 'banking'
    | 'tuition'
    | 'student'
    | 'verification'
    | 'notification'
    | 'ledger'
    | 'account'
    | 'payment'
    | 'history-projection'
    | 'reconciliation',
  env = process.env,
) {
  const schema =
    role === 'banking'
      ? bankingSchema
      : role === 'tuition'
        ? tuitionSchema
        : role === 'student'
          ? studentSchema
          : role === 'verification'
            ? verificationSchema
            : role === 'notification'
              ? notificationSchema
              : role === 'ledger'
                ? ledgerSchema
                : role === 'account'
                  ? accountSchema
                  : role === 'payment'
                    ? paymentSchema
                    : role === 'history-projection'
                      ? historyProjectionSchema
                      : reconciliationSchema;
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(`Invalid ${role} configuration fields: ${fields.join(', ')}`);
  }
  return result.data;
}
