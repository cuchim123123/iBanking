import { nonNegativeVndAmountSchema, normalizedUuidSchema } from '@ibanking/contracts';
import { z } from 'zod';

export const customerIdParamSchema = normalizedUuidSchema;

export const createCustomerAccountSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{2,64}$/),
  password: z.string().min(6).max(256),
  fullName: z.string().trim().min(1).max(128),
  phone: z.string().trim().min(1).max(32),
  email: z.email(),
  postedBalanceVnd: nonNegativeVndAmountSchema.optional(),
});

export const updateCustomerAccountSchema = z
  .object({
    fullName: z.string().trim().min(1).max(128).optional(),
    phone: z.string().trim().min(1).max(32).optional(),
    email: z.email().optional(),
    postedBalanceVnd: nonNegativeVndAmountSchema.optional(),
  })
  .refine(
    (data) =>
      data.fullName !== undefined ||
      data.phone !== undefined ||
      data.email !== undefined ||
      data.postedBalanceVnd !== undefined,
    { message: 'Provide at least one field to update' },
  );

export type CreateCustomerAccountDto = z.infer<typeof createCustomerAccountSchema>;
export type UpdateCustomerAccountDto = z.infer<typeof updateCustomerAccountSchema>;
