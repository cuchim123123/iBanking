import { useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { getAccount, login, lookupTuition } from './api';
import { PaymentPanel } from './payment-panel';

type Session = {
  token: string;
  account: Awaited<ReturnType<typeof getAccount>>;
};

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : 'Please try again.';
}

function SignIn({ onLogin }: { onLogin(session: Session): void }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    setPending(true);
    try {
      const { accessToken } = await login(String(form.get('username')), String(form.get('password')));
      onLogin({ token: accessToken, account: await getAccount(accessToken) });
    } catch (error) {
      setError(describeError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>Sign in</h2>
      <label>Username <input name="username" autoComplete="username" maxLength={128} required /></label>
      <label>Password <input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>
      <button disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function Dashboard({ session, onLogout }: { session: Session; onLogout(): void }) {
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

function App() {
  const [session, setSession] = useState<Session | null>(null);
  return (
    <main>
      <h1>iBanking Tuition Payment</h1>
      {session ? <Dashboard session={session} onLogout={() => setSession(null)} /> : <SignIn onLogin={setSession} />}
    </main>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('Missing application root');
createRoot(root).render(<App />);
