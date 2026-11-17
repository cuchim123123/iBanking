import { useState, type FormEvent } from 'react';
import { describeError, getAccount, login } from '../../api/banking';
import { EyeIcon, EyeOffIcon } from '../../components/icons';

export type Session = {
  token: string;
  account: Awaited<ReturnType<typeof getAccount>>;
};

export function SignIn({ onLogin }: { onLogin(session: Session): void }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    setPending(true);
    try {
      const { accessToken } = await login(
        String(form.get('username')),
        String(form.get('password')),
      );
      try {
        localStorage.setItem('ibanking_customer_token', accessToken);
      } catch {
        // ignore
      }
      onLogin({ token: accessToken, account: await getAccount(accessToken) });
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="auth-layout">
      <form onSubmit={submit} className="auth-card">
        <div>
          <h2 className="auth-card__title">Sign in</h2>
        </div>

        <div className="field">
          <label htmlFor="signin-username" className="field-label">
            Username
          </label>
          <input
            id="signin-username"
            name="username"
            className="input"
            autoComplete="username"
            maxLength={128}
            placeholder="Enter username"
            required
          />
        </div>

        <div className="field">
          <label htmlFor="signin-password" className="field-label">
            Password
          </label>
          <div className="input-wrap">
            <input
              id="signin-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              className="input input--with-action"
              autoComplete="current-password"
              maxLength={256}
              placeholder="Enter secret phrase"
              required
            />
            <button
              type="button"
              className="input-action"
              aria-pressed={showPassword}
              aria-label={showPassword ? 'Hide secret characters' : 'Show secret characters'}
              onClick={() => setShowPassword((visible) => !visible)}
            >
              {showPassword ? <EyeOffIcon size={17} /> : <EyeIcon size={17} />}
            </button>
          </div>
        </div>

        <button type="submit" className="btn btn--primary btn--full" disabled={pending}>
          {pending && <span className="spinner" aria-hidden="true" />}
          {pending ? 'Signing in…' : 'Sign in'}
        </button>

        {error && (
          <p role="alert" className="alert alert--error">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
