import { useEffect, useRef, useState } from 'react';
import type { SsePaymentUpdatedPayload } from '@ibanking/contracts/sse';
import type { HistoryPage } from '../../hooks/use-payment-history';

interface Options {
  currentInvoiceId: string | undefined;
  completedInvoiceId: string | null;
  history: HistoryPage | null;
  refreshHistory(): Promise<void>;
  refreshTuition(): Promise<void>;
  onFailure(error: unknown): void;
}

export function usePaymentCompletion(options: Options) {
  const [toast, setToast] = useState<{ kind: 'success' | 'failure'; amountVnd: string } | null>(
    null,
  );
  const notified = useRef(new Set<string>());
  const refreshing = useRef(new Set<string>());

  useEffect(() => {
    for (const entry of options.history?.items ?? []) {
      if (entry.status === 'SUCCEEDED' || entry.status === 'FAILED')
        notified.current.add(entry.paymentId);
    }
  }, [options.history]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5_000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function refreshCompleted(invoiceId: string) {
    if (refreshing.current.has(invoiceId)) return;
    const active = options.currentInvoiceId === invoiceId;
    if (options.completedInvoiceId === invoiceId) return;
    refreshing.current.add(invoiceId);
    try {
      await Promise.all([
        active ? options.refreshTuition().catch(options.onFailure) : undefined,
        active || options.history ? options.refreshHistory() : undefined,
      ]);
    } finally {
      refreshing.current.delete(invoiceId);
    }
  }

  function onPaymentUpdated(event: SsePaymentUpdatedPayload) {
    const succeeded = event.status === 'SUCCEEDED';
    const released =
      event.status === 'FAILED' && event.failureCode === 'ALREADY_PAID' && event.releasedHold;
    if ((succeeded || released) && !notified.current.has(event.paymentId)) {
      notified.current.add(event.paymentId);
      setToast({ kind: succeeded ? 'success' : 'failure', amountVnd: event.amountVnd });
    }
    if (succeeded) void refreshCompleted(event.invoiceId);
  }

  return { toast, onPaymentUpdated, refreshCompleted };
}
