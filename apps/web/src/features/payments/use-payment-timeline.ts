import { useRef, useState } from 'react';
import type { PaymentTimelineResponse } from '@ibanking/contracts/events';
import { describeError, isUnauthorizedError } from '../../api/banking';
import { paymentTimeline } from '../../api/banking-timeline';

export function usePaymentTimeline(token: string, onSessionExpired: () => void) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [timeline, setTimeline] = useState<PaymentTimelineResponse | null>(null);
  const [error, setError] = useState('');
  const revision = useRef(0);

  async function toggle(paymentId: string) {
    const current = ++revision.current;
    const open = paymentId !== expandedId;
    setExpandedId(open ? paymentId : null);
    setPending(open);
    setTimeline(null);
    setError('');
    if (!open) return;
    try {
      const result = await paymentTimeline(token, paymentId);
      if (current === revision.current) setTimeline(result);
    } catch (failure) {
      if (current !== revision.current) return;
      if (isUnauthorizedError(failure)) {
        onSessionExpired();
        return;
      }
      setError(describeError(failure));
    } finally {
      if (current === revision.current) setPending(false);
    }
  }

  return { expandedId, pending, timeline, error, toggle };
}
