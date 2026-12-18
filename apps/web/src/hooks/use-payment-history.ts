import { useRef, useState } from 'react';
import {
  describeError,
  isUnauthorizedError,
  paymentHistory,
  type HistoryFilterParams,
} from '../api/banking';

export type HistoryPage = Awaited<ReturnType<typeof paymentHistory>>;

export function mergeHistoryPage(
  current: HistoryPage | null,
  page: HistoryPage,
  cursor?: string,
): HistoryPage {
  if (!cursor || !current) return page;
  const known = new Set(current.items.map((item) => item.paymentId));
  return {
    ...page,
    items: [...current.items, ...page.items.filter((item) => !known.has(item.paymentId))],
  };
}

export function usePaymentHistory(token: string, onSessionExpired: () => void) {
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const latestRequest = useRef(0);
  const appliedFilters = useRef<Omit<HistoryFilterParams, 'cursor'>>({});

  async function load(cursorOrFilters?: string | HistoryFilterParams) {
    const request = ++latestRequest.current;
    const filters: HistoryFilterParams =
      typeof cursorOrFilters === 'string' ? { cursor: cursorOrFilters } : (cursorOrFilters ?? {});
    setError('');
    setPending(true);
    try {
      const page = await paymentHistory(token, filters);
      if (request !== latestRequest.current) return;
      if (!filters.cursor) appliedFilters.current = filters;
      setHistory((current) => mergeHistoryPage(current, page, filters.cursor));
    } catch (failure) {
      if (request !== latestRequest.current) return;
      if (isUnauthorizedError(failure)) {
        onSessionExpired();
        return;
      }
      setError(describeError(failure));
    } finally {
      if (request === latestRequest.current) setPending(false);
    }
  }

  return {
    history,
    pending,
    error,
    load,
    loadMore: (cursor: string) => load({ ...appliedFilters.current, cursor }),
    refresh: () => load(appliedFilters.current),
  };
}
