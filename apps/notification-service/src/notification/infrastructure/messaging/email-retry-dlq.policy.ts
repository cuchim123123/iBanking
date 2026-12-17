import type { EmailRetryEnvelope } from '@ibanking/contracts';

export const EmailRetryAndDlqPolicy = {
  computeWakeEpochMs(envelope: EmailRetryEnvelope): number {
    if (envelope.originalEvent.eventType === 'banking.email.otp-requested.v1') {
      const otpExpiresMs = Date.parse(envelope.originalEvent.payload.expiresAt);
      if (!Number.isNaN(otpExpiresMs)) {
        return Math.min(envelope.deliverAfterEpochMs, otpExpiresMs);
      }
    }
    return envelope.deliverAfterEpochMs;
  },
};
