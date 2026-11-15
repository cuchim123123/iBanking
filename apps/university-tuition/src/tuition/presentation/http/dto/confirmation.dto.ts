import { z } from 'zod';
import { apiError } from '@ibanking/runtime/http-errors';
import type { ExportPosition } from '../../../application/ports/dao/terminal-export.dao.port';

export const paymentIdParamSchema = z.uuid();

const positionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n));

const cursorSchema = z.tuple([z.literal(1), z.string(), positionSchema, positionSchema]);

export const exportLimitQuerySchema = z.union([
  z.undefined().transform(() => 50),
  z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(100)),
]);

export function decodeExportCursor(value: unknown, bankId: string): ExportPosition {
  try {
    const encoded = z
      .string()
      .max(512)
      .regex(/^[A-Za-z0-9_-]+$/)
      .parse(value);
    const [, scope, upper, after] = cursorSchema.parse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString()),
    );
    if (scope === bankId && BigInt(after) <= BigInt(upper)) return { upper, after };
  } catch {
    // All malformed cursors use the same partner error.
  }
  throw apiError(400, 'VALIDATION_ERROR', 'Invalid export cursor');
}
