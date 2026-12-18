import { useState } from 'react';
import {
  describeError,
  isUnauthorizedError,
  lookupTuition,
  normalizeStudentId,
} from '../api/banking';

export type TuitionResult = Awaited<ReturnType<typeof lookupTuition>>;

export function parseStudentLookupInput(raw: FormDataEntryValue | null): string {
  return normalizeStudentId(String(raw ?? ''));
}

export function useTuitionLookup(token: string, onSessionExpired: () => void) {
  const [tuition, setTuition] = useState<TuitionResult | null>(null);
  const [completedInvoiceId, setCompletedInvoiceId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function lookup(rawStudentId: FormDataEntryValue | null) {
    setTuition(null);
    setCompletedInvoiceId(null);
    setError('');

    let studentId: string;
    try {
      studentId = parseStudentLookupInput(rawStudentId);
    } catch (failure) {
      setError(describeError(failure));
      return;
    }

    setPending(true);
    try {
      setTuition(await lookupTuition(token, studentId));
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

  async function refreshPaidTuition() {
    if (!tuition) return;
    const invoiceId = tuition.invoice.invoiceId;
    const updated = await lookupTuition(token, tuition.student.studentId);
    if (updated.invoice.invoiceId !== invoiceId) return;
    if (updated.invoice.status === 'PAID' && updated.paymentStatus === 'SUCCEEDED') {
      setCompletedInvoiceId(invoiceId);
    }
    setTuition((current) => (current?.invoice.invoiceId === invoiceId ? updated : current));
  }

  return {
    tuition,
    completedInvoiceId,
    error,
    pending,
    lookup,
    refreshPaidTuition,
  };
}
