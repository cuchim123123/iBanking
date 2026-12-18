import { describe, expect, it, vi } from 'vitest';
import { NodeOtpCryptography } from '../../../infrastructure/crypto/node-otp-cryptography.adapter';
import type { CreateActiveChallengeResult } from '../../ports/otp-challenge-store.port';
import { otpStore, otpUow } from '../../../../../test/otp-harness';
import {
  ChallengeAlreadyFinalizedError,
  ChallengeExpiredError,
  OtpChallengeIssuance,
} from '../shared/otp-challenge-issuance';
import { ReissueChallengeHandler } from '../reissue-challenge/reissue-challenge.handler';
import { CreateChallengeHandler } from './create-challenge.handler';

const input = {
  paymentId: 'PAY-123',
  payerId: 'PAYER-456',
  amountVnd: 2_000_000n,
  recipientEmail: 'payer@example.test',
};
const clock = new Date('2026-12-18T00:00:00Z');
const expiresAt = new Date(clock.getTime() + 300_000);

function setup(initial?: { challengeId: string; generation: number; expiresAt: Date }) {
  const reserve = vi.fn(
    async (request: { generation?: number }): Promise<CreateActiveChallengeResult> => ({
      kind: 'CREATED' as const,
      generation: request.generation!,
      expiresAt,
      ttlSeconds: 300,
    }),
  );
  const store = otpStore({ tryCreateActiveChallenge: reserve });
  const evidence = {
    findByPaymentId: vi.fn().mockResolvedValue(null),
    recordLocked: vi.fn(),
    recordVerified: vi.fn(),
  };
  const publishOtpEmailRequested = vi.fn();
  const issuer = new OtpChallengeIssuance(
    store,
    otpUow(evidence, { publishOtpEmailRequested }, initial, clock),
    new NodeOtpCryptography('super-secret-key-32-chars-long-minimum'),
  );
  return {
    create: new CreateChallengeHandler(issuer),
    reissue: new ReissueChallengeHandler(issuer),
    reserve,
    store,
    publishOtpEmailRequested,
    evidence,
  };
}

describe('OTP issuance', () => {
  it('publishes one challenge and returns its durable metadata on an initiation replay after a cache wipe', async () => {
    const { create, reserve, publishOtpEmailRequested } = setup();
    const result = await create.execute(input);
    expect(result).toMatchObject({ generation: 1, ttlSeconds: 300 });
    expect(await create.execute(input)).toEqual(result);
    expect(reserve).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        paymentId: 'pay-123',
        generation: 1,
        expectedChallengeId: null,
      }),
    );
    expect(publishOtpEmailRequested).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        challengeId: result.challengeId,
        generation: 1,
      }),
    );
  });

  it('reissues a lost active challenge using the next durable generation', async () => {
    const { reissue, reserve } = setup({ challengeId: 'old', generation: 7, expiresAt });
    expect(await reissue.execute({ ...input, requestKey: 'recover-1' })).toMatchObject({
      generation: 8,
    });
    expect(reserve).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        generation: 8,
        expectedChallengeId: null,
      }),
    );
  });

  it('blocks expiry and committed verification before reserving a code', async () => {
    const expired = setup({ challengeId: 'old', generation: 1, expiresAt: clock });
    await expect(expired.reissue.execute(input)).rejects.toThrow(ChallengeExpiredError);
    expect(expired.reserve).not.toHaveBeenCalled();

    const committed = setup();
    committed.evidence.findByPaymentId.mockResolvedValueOnce({ status: 'CONSUMED' });
    await expect(committed.reissue.execute(input)).rejects.toThrow(ChallengeAlreadyFinalizedError);
    expect(committed.reserve).not.toHaveBeenCalled();
  });

  it('retries a code collision and leaves cache cleanup to replay on ambiguous PostgreSQL failure', async () => {
    const { create, reserve, store, publishOtpEmailRequested } = setup();
    reserve.mockResolvedValueOnce({ kind: 'CODE_COLLISION' });
    publishOtpEmailRequested.mockRejectedValueOnce(new Error('outbox unavailable'));
    await expect(create.execute(input)).rejects.toThrow('outbox unavailable');
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(store.markOutboxPublished).not.toHaveBeenCalled();
    expect(store.abortUnpublishedChallenge).not.toHaveBeenCalled();
  });
});
