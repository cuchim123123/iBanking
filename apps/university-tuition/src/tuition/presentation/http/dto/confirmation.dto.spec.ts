import { describe, expect, it } from 'vitest';
import { decodeExportCursor, exportLimitQuerySchema } from './confirmation.dto';

function encodeCursor(tuple: unknown[]) {
  return Buffer.from(JSON.stringify(tuple)).toString('base64url');
}

describe('University confirmation DTO validation', () => {
  it('parses bounded export limits and defaults undefined to 50', () => {
    expect(exportLimitQuerySchema.parse(undefined)).toBe(50);
    expect(exportLimitQuerySchema.parse('25')).toBe(25);
    expect(exportLimitQuerySchema.safeParse('101').success).toBe(false);
    expect(exportLimitQuerySchema.safeParse('0').success).toBe(false);
  });

  it('decodes valid bank-scoped export cursors', () => {
    const encoded = encodeCursor([1, 'bank-1', '100', '25']);
    expect(decodeExportCursor(encoded, 'bank-1')).toEqual({ upper: '100', after: '25' });
  });

  it('rejects mismatched bank scopes, inverted cursors, and oversized BigInt positions', () => {
    expect(() =>
      decodeExportCursor(encodeCursor([1, 'other-bank', '100', '25']), 'bank-1'),
    ).toThrowError('Invalid export cursor');
    expect(() =>
      decodeExportCursor(encodeCursor([1, 'bank-1', '25', '100']), 'bank-1'),
    ).toThrowError('Invalid export cursor');
    expect(() =>
      decodeExportCursor(encodeCursor([1, 'bank-1', '9223372036854775808', '1']), 'bank-1'),
    ).toThrowError('Invalid export cursor');
    expect(() => decodeExportCursor('not-valid-base64!', 'bank-1')).toThrowError(
      'Invalid export cursor',
    );
  });
});
