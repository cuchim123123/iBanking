import { describe, it, expect } from 'vitest';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { verificationReply } from './grpc-verification-client.adapter';

describe('Verification gRPC result translation', () => {
  it('accepts only exact numeric or named success and rejects unknown values', () => {
    const translate = (result: unknown) =>
      verificationReply({ result: result as VerifyChallengeResult, remaining_attempts: 0 });
    for (const result of [1, 'VERIFY_CHALLENGE_RESULT_SUCCESS', 'SUCCESS'])
      expect(translate(result)).toEqual({ result: 'VERIFIED' });
    for (const result of [0, 99, 'NOT_SUCCESS', 'UNLOCKED', null])
      expect(() => translate(result)).toThrow('Unknown Verification result');
  });
  it('preserves an explicit replacement instruction', () => {
    expect(
      verificationReply({
        result: VerifyChallengeResult.NOT_FOUND,
        remaining_attempts: 0,
        otp_reissue_required: true,
      }),
    ).toEqual({ result: 'NOT_FOUND', reissueRequired: true });
  });
});
