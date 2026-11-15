import { useState } from 'react';
import { describeError, isUnauthorizedError, paymentHistory } from '../api/banking';

export type HistoryPage = Awaited<ReturnType<typeof paymentHistory>>;

export function mergeHistoryPage(
  current: HistoryPage | null,
  page: HistoryPage,
  cursor?: string,
): HistoryPage {
  if (!cursor || !current) return page;
  return { ...page, items: [...current.items, ...page.items] };
}

export function usePaymentHistory(token: string, onSessionExpired: () => void) {
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function load(cursor?: string) {
    setError('');
    setPending(true);
    try {
      const page = await paymentHistory(token, cursor);
      setHistory((current) => mergeHistoryPage(current, page, cursor));
    } catch (failure) {
      if (isUnauthorizedError(failure)) {
        onSessionExpired();
        return;
      }
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }

  return { history, pending, error, load };
}
