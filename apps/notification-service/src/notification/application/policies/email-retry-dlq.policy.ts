import { KAFKA_TOPICS, type EmailRequestEvent, type EmailRetryEnvelope } from '@ibanking/contracts';

export const EmailRetryAndDlqPolicy = {
  resolveRetryTarget(
    delayTier: '15s' | '60s',
    config: { EMAIL_RETRY_15S_MS: number; EMAIL_RETRY_60S_MS: number },
  ): { topic: string; delayMs: number } {
    return delayTier === '15s'
      ? { topic: KAFKA_TOPICS.EMAIL_RETRY_15S, delayMs: config.EMAIL_RETRY_15S_MS }
      : { topic: KAFKA_TOPICS.EMAIL_RETRY_60S, delayMs: config.EMAIL_RETRY_60S_MS };
  },

  redactPiiForDlq(event: EmailRequestEvent): EmailRequestEvent {
    if (event.eventType === 'banking.email.otp-requested.v1') {
      return {
        ...event,
        payload: { ...event.payload, recipientEmail: '***@redacted' },
      };
    }
    return {
      ...event,
      payload: { ...event.payload, recipientEmail: '***@redacted' },
    };
  },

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
