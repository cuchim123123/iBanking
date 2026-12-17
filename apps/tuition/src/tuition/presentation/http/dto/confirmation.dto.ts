import { z } from 'zod';
import { normalizedUuidSchema } from '@ibanking/contracts/tuition';
import { nonNegativeVndAmountSchema } from '@ibanking/contracts/vnd-amount';
import { apiError } from '@ibanking/runtime/http-errors';
import { pageLimitQuerySchema } from '@ibanking/runtime/zod-validation.pipe';
import type { ExportPosition } from '../../../application/ports/dao/terminal-export.dao.port';

export const paymentIdParamSchema = normalizedUuidSchema;

const cursorSchema = z.tuple([
  z.literal(1),
  z.string(),
  nonNegativeVndAmountSchema,
  nonNegativeVndAmountSchema,
]);

export const exportModeQuerySchema = z.literal('incremental').optional();

export const exportLimitQuerySchema = pageLimitQuerySchema(50, 100);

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

export function encodeExportCursor(bankId: string, position: ExportPosition | null): string | null {
  if (!position) return null;
  return Buffer.from(JSON.stringify([1, bankId, position.upper, position.after])).toString(
    'base64url',
  );
}
