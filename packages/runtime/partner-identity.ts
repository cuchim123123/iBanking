import { createHash, timingSafeEqual } from 'node:crypto';
import { bearerToken, type Submission } from '@ibanking/contracts';

export function validPartnerToken(header: string | undefined, secret: string): boolean {
  const token = Buffer.from(bearerToken(header) ?? '');
  const expected = Buffer.from(secret);
  return token.length === expected.length && timingSafeEqual(token, expected);
}

export function submissionFingerprint(bankId: string, paymentId: string, body: Submission): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'tuition-submission-v1',
        bankId,
        paymentId.toLowerCase(),
        body.obligationId,
        body.expectedVersion,
        body.amountVnd,
        body.currency,
        body.acceptUntil,
      ]),
    )
    .digest('hex');
}
