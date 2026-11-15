import { z } from 'zod';

export const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

export const positiveVndAmountSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .pipe(z.string().refine((value) => BigInt(value) <= MAX_PG_BIGINT));
