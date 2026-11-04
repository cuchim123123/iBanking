import { z } from 'zod';

export const serviceSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_TIMEOUT_MS: z.coerce.number().int().positive(),
});

const bankingSchema = serviceSchema.extend({
  UNIVERSITY_BASE_URL: z.url({ protocol: /^https?$/ }),
  UNIVERSITY_TIMEOUT_MS: z.coerce.number().int().positive(),
});

export type ServiceConfig = z.infer<typeof serviceSchema>;
export type BankingConfig = z.infer<typeof bankingSchema>;

export const SERVICE_CONFIG = Symbol('SERVICE_CONFIG');

export function loadConfig(role: 'banking', env?: NodeJS.ProcessEnv): BankingConfig;
export function loadConfig(role: 'university', env?: NodeJS.ProcessEnv): ServiceConfig;
export function loadConfig(role: 'banking' | 'university', env = process.env) {
  const schema = role === 'banking' ? bankingSchema : serviceSchema;
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(`Invalid ${role} configuration fields: ${fields.join(', ')}`);
  }
  return result.data;
}
