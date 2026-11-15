import { z } from 'zod';

export const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

export const POSITIVE_VND_AMOUNT_REGEX = /^[1-9][0-9]{0,18}$/;
export const NON_NEGATIVE_VND_AMOUNT_REGEX = /^(0|[1-9][0-9]{0,18})$/;

export const positiveVndAmountSchema = z
  .string()
  .regex(POSITIVE_VND_AMOUNT_REGEX)
  .pipe(z.string().refine((value) => BigInt(value) <= MAX_PG_BIGINT));

export const nonNegativeVndAmountSchema = z
  .string()
  .regex(NON_NEGATIVE_VND_AMOUNT_REGEX)
  .pipe(z.string().refine((value) => BigInt(value) <= MAX_PG_BIGINT));
