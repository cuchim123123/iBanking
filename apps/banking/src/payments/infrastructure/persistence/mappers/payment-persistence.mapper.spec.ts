import { describe, expect, it } from 'vitest';
import {
  parseStoredAuthorization,
  parseStoredPending,
  toPendingJson,
} from './payment-persistence.mapper';

describe('payment persistence mappers', () => {
  const pending = {
    paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
    status: 'PENDING_OTP' as const,
    amountVnd: '1500000',
    otpExpiresAt: '2026-11-15T10:00:00.000Z',
    deliveryStatus: 'REQUESTED' as const,
  };

  it('parses valid stored pending responses and rejects corrupted JSONB payloads', () => {
    expect(parseStoredPending(pending)).toEqual(pending);
    expect(toPendingJson(pending)).toEqual(pending);
    expect(() => parseStoredPending({ ...pending, amountVnd: '-10' })).toThrowError(
      'Corrupted initiated operation response in operations',
    );
  });

  it('parses valid stored authorization outcomes and failures while rejecting corrupted payloads', () => {
    const processing = { paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1', status: 'PROCESSING' };
    const failure = { error: 'OTP_INVALID' };

    expect(parseStoredAuthorization(processing)).toEqual(processing);
    expect(parseStoredAuthorization(failure)).toEqual(failure);
    expect(() => parseStoredAuthorization({ error: 'UNKNOWN_CODE' })).toThrowError(
      'Corrupted verification operation response in operations',
    );
  });
});
