import { useState, type FormEvent } from 'react';
import { getWallet, isUnauthorizedError, paymentStatus } from '../api/banking';
import type { Session } from '../features/auth/sign-in';
import { PaymentPanel } from '../features/payments/payment-panel';
import { usePaymentHistory } from '../hooks/use-payment-history';
import { useTuitionLookup } from '../hooks/use-tuition-lookup';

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
  const notifyExpired = () => onLogout('Your session has expired. Please sign in again.');

  const {
    tuition,
    completedInvoiceId,
    error: tuitionError,
    pending: tuitionPending,
    lookup,
    refreshPaidTuition,
  } = useTuitionLookup(session.token, notifyExpired);

  const {
    history,
    pending: historyPending,
    error: historyError,
    load: showHistory,
  } = usePaymentHistory(session.token, notifyExpired);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookup(new FormData(event.currentTarget).get('studentId'));
  }

  async function refreshPayment(status: Awaited<ReturnType<typeof paymentStatus>>['status']) {
    try {
      setBalance(await getWallet(session.token));
      if (status !== 'SUCCEEDED') return;
      await refreshPaidTuition();
      await showHistory();
    } catch (failure) {
      if (isUnauthorizedError(failure)) notifyExpired();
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
        <button disabled={tuitionPending}>
          {tuitionPending ? 'Looking up…' : 'Look up tuition'}
        </button>
        {tuitionError && <p role="alert">{tuitionError}</p>}
      </form>
      {tuition && (
        <section aria-label="Tuition result" aria-live="polite">
          <h3>
            {tuition.student.fullName} ({tuition.student.studentId})
          </h3>
          <p>Tuition: {vnd.format(BigInt(tuition.invoice.amountVnd))}</p>
          <p>Status: {tuition.invoice.status === 'PAID' ? 'Paid' : 'Unpaid'}</p>
          {completedInvoiceId === tuition.invoice.invoiceId && (
            <p role="status">Payment succeeded.</p>
          )}
          {tuition.invoice.status === 'UNPAID' && (
            <PaymentPanel
              key={tuition.invoice.invoiceId}
              token={session.token}
              invoiceId={tuition.invoice.invoiceId}
              studentId={tuition.student.studentId}
              onStatus={refreshPayment}
              onSessionExpired={notifyExpired}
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
