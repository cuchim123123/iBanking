import { useState, type FormEvent } from 'react';
import { describeError, getAccount, login } from '../../api/banking';

export type Session = {
  token: string;
  account: Awaited<ReturnType<typeof getAccount>>;
};

export function SignIn({ onLogin }: { onLogin(session: Session): void }) {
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
