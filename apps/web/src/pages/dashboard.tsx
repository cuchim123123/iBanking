import { useState, type FormEvent } from 'react';
import {
  describeError,
  getWallet,
  isUnauthorizedError,
  lookupTuition,
  normalizeStudentId,
  paymentHistory,
  paymentStatus,
} from '../api/banking';
import type { Session } from '../features/auth/sign-in';
import { PaymentPanel } from '../features/payments/payment-panel';

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

export function Dashboard({
  session,
  onLogout,
}: {
  session: Session;
  onLogout(reason?: string): void;
}) {
  const [profile] = session.account;
  const [balance, setBalance] = useState(session.account[1]);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof paymentHistory>> | null>(null);
  const [historyPending, setHistoryPending] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [completed, setCompleted] = useState<string | null>(null);
  const [tuition, setTuition] = useState<Awaited<ReturnType<typeof lookupTuition>> | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  function expireSession(failure: unknown): boolean {
    if (!isUnauthorizedError(failure)) return false;
    onLogout('Your session has expired. Please sign in again.');
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTuition(null);
    setCompleted(null);
    setError('');

    let studentId: string;
    try {
      studentId = normalizeStudentId(
        String(new FormData(event.currentTarget).get('studentId') ?? ''),
      );
    } catch (failure) {
      setError(describeError(failure));
      return;
    }

    setPending(true);
    try {
      setTuition(await lookupTuition(session.token, studentId));
    } catch (failure) {
      if (expireSession(failure)) return;
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }

  async function showHistory(cursor?: string) {
    setHistoryError('');
    setHistoryPending(true);
    try {
      const page = await paymentHistory(session.token, cursor);
      setHistory((current) =>
        cursor && current ? { ...page, items: [...current.items, ...page.items] } : page,
      );
    } catch (failure) {
      if (expireSession(failure)) return;
      setHistoryError(describeError(failure));
    } finally {
      setHistoryPending(false);
    }
  }

  async function refreshPayment(status: Awaited<ReturnType<typeof paymentStatus>>['status']) {
    try {
      setBalance(await getWallet(session.token));
      if (status !== 'SUCCEEDED' || !tuition) return;
      const invoiceId = tuition.invoice.invoiceId;
      const updated = await lookupTuition(session.token, tuition.student.studentId);
      await showHistory();
      setCompleted(invoiceId);
      setTuition((current) => (current?.invoice.invoiceId === invoiceId ? updated : current));
    } catch (failure) {
      expireSession(failure);
    }
  }

  return (
    <>
      <section aria-label="Account">
        <h2>{profile.fullName}</h2>
        <p>
          {profile.email} · {profile.phone}
        </p>
        <p>Posted balance: {vnd.format(BigInt(balance.postedBalanceVnd))}</p>
        <p>Available balance: {vnd.format(BigInt(balance.availableBalanceVnd))}</p>
        <button onClick={() => onLogout()}>Sign out</button>
      </section>
      <form onSubmit={submit}>
        <h2>Tuition lookup</h2>
        <label>
          Student ID (MSSV) <input name="studentId" maxLength={64} required />
        </label>
        <button disabled={pending}>{pending ? 'Looking up…' : 'Look up tuition'}</button>
        {error && <p role="alert">{error}</p>}
      </form>
      {tuition && (
        <section aria-label="Tuition result" aria-live="polite">
          <h3>
            {tuition.student.fullName} ({tuition.student.studentId})
          </h3>
          <p>Tuition: {vnd.format(BigInt(tuition.invoice.amountVnd))}</p>
          <p>Status: {tuition.invoice.status === 'PAID' ? 'Paid' : 'Unpaid'}</p>
          {completed === tuition.invoice.invoiceId && <p role="status">Payment succeeded.</p>}
          {tuition.invoice.status === 'UNPAID' && (
            <PaymentPanel
              key={tuition.invoice.invoiceId}
              token={session.token}
              invoiceId={tuition.invoice.invoiceId}
              studentId={tuition.student.studentId}
              onStatus={refreshPayment}
              onSessionExpired={() => onLogout('Your session has expired. Please sign in again.')}
            />
          )}
        </section>
      )}
      <section aria-label="Transaction history">
        <h2>Transaction history</h2>
        <button disabled={historyPending} onClick={() => void showHistory()}>
          View transaction history
        </button>
        {history &&
          (history.items.length ? (
            <ul>
              {history.items.map((entry) => (
                <li key={entry.paymentId}>
                  {vnd.format(BigInt(entry.amountVnd))} ·{' '}
                  {new Date(entry.postedAt).toLocaleString()} · {entry.paymentId}
                </li>
              ))}
            </ul>
          ) : (
            <p>No completed tuition payments.</p>
          ))}
        {history?.nextCursor && (
          <button
            disabled={historyPending}
            onClick={() => void showHistory(history.nextCursor ?? undefined)}
          >
            Load more
          </button>
        )}
        {historyError && <p role="alert">{historyError}</p>}
      </section>
    </>
  );
}
