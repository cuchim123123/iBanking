import { z } from 'zod';

/**
 * Strict UTC timestamp with exact 6 fractional microsecond digits (`YYYY-MM-DDTHH:mm:ss.uuuuuuZ`).
 * Using fixed-width 27-character ASCII strings guarantees lexicographical and chronological parity
 * across PostgreSQL `to_char(..., 'US')`, Kafka CDC payloads, and MongoDB BSON indexes.
 */
export const utcMicrosecondIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

export function formatUtcMicrosecondIso(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new Error('Cannot format invalid Date to UTC microsecond ISO string');
  }
  const formatted = date.toISOString().replace(/(\.\d{3})Z$/, '$1000Z');
  return utcMicrosecondIsoSchema.parse(formatted);
}
