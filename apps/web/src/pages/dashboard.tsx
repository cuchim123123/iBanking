import { useState, type FormEvent } from 'react';
import { describeError, lookupTuition } from '../api/banking';
import type { Session } from '../features/auth/sign-in';
import { PaymentPanel } from '../features/payments/payment-panel';

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

export function Dashboard({ session, onLogout }: { session: Session; onLogout(): void }) {
  const [profile, balance] = session.account;
  const [tuition, setTuition] = useState<Awaited<ReturnType<typeof lookupTuition>> | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const studentId = String(new FormData(event.currentTarget).get('studentId')).trim();
    setTuition(null);
    setError('');
    setPending(true);
    try {
      setTuition(await lookupTuition(session.token, studentId));
    } catch (error) {
      setError(describeError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section aria-label="Account">
        <h2>{profile.fullName}</h2>
        <p>{profile.email} · {profile.phone}</p>
        <p>Posted balance: {vnd.format(BigInt(balance.postedBalanceVnd))}</p>
        <p>Available balance: {vnd.format(BigInt(balance.availableBalanceVnd))}</p>
        <button onClick={onLogout}>Sign out</button>
      </section>
      <form onSubmit={submit}>
        <h2>Tuition lookup</h2>
        <label>Student ID (MSSV) <input name="studentId" maxLength={64} required /></label>
        <button disabled={pending}>{pending ? 'Looking up…' : 'Look up tuition'}</button>
        {error && <p role="alert">{error}</p>}
      </form>
      {tuition && (
        <section aria-label="Tuition result" aria-live="polite">
          <h3>{tuition.student.fullName} ({tuition.student.studentId})</h3>
          <p>Tuition: {vnd.format(BigInt(tuition.invoice.amountVnd))}</p>
          <p>Status: {tuition.invoice.status === 'PAID' ? 'Paid' : 'Unpaid'}</p>
          {tuition.invoice.status === 'UNPAID' && (
            <PaymentPanel key={tuition.invoice.invoiceId} token={session.token}
              invoiceId={tuition.invoice.invoiceId} studentId={tuition.student.studentId} />
          )}
        </section>
      )}
    </>
  );
}
