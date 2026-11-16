import {
  paymentTimelineResponseSchema,
  type PaymentTimelineResponse,
} from '@ibanking/contracts/events';
import { BankingApiError } from './banking';

export async function paymentTimeline(
  token: string,
  paymentId: string,
): Promise<PaymentTimelineResponse> {
  const response = await fetch(`/api/v1/payments/${encodeURIComponent(paymentId)}/timeline`, {
    headers: { authorization: `Bearer ${token}` },
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const errorBody =
      payload && typeof payload === 'object'
        ? (payload as { message?: unknown; code?: unknown })
        : {};
    throw new BankingApiError(
      typeof errorBody.message === 'string' ? errorBody.message : 'Unable to load payment timeline',
      response.status,
      typeof errorBody.code === 'string' ? errorBody.code : undefined,
    );
  }

  return paymentTimelineResponseSchema.parse(payload);
}
