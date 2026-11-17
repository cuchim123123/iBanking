import { useState, type FormEvent } from 'react';
import { describeError, getAccount, login } from '../../api/banking';
import { ClockIcon, EyeIcon, EyeOffIcon, LockIcon, ShieldCheckIcon } from '../../components/icons';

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
          <p className="auth-card__lead">
            Sign in with your Banking payer credentials to look up tuition and authorize payment.
          </p>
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

      <aside className="auth-aside" aria-label="Security safeguards">
        <div>
          <p className="auth-aside__eyebrow">Protected Settlement Workflow</p>
          <h3 className="auth-aside__title">
            Every tuition payment is guarded by hold-first funds reservation and single-use OTP.
          </h3>
        </div>

        <ul className="auth-features">
          <li className="auth-feature">
            <span className="auth-feature__icon">
              <ShieldCheckIcon size={16} />
            </span>
            <div>
              <p className="auth-feature__name">Authoritative University Verification</p>
              <p className="auth-feature__desc">
                Obligation fees and open status are verified live before funds leave your wallet.
              </p>
            </div>
          </li>

          <li className="auth-feature">
            <span className="auth-feature__icon">
              <ClockIcon size={16} />
            </span>
            <div>
              <p className="auth-feature__name">Single-Use 6-Digit Email OTP</p>
              <p className="auth-feature__desc">
                Each authorization sends a unique 6-digit code valid for up to 5 minutes.
              </p>
            </div>
          </li>

          <li className="auth-feature">
            <span className="auth-feature__icon">
              <LockIcon size={16} />
            </span>
            <div>
              <p className="auth-feature__name">Guaranteed Double-Entry Finality</p>
              <p className="auth-feature__desc">
                Reserved funds settle strictly once or are released back to your available balance.
              </p>
            </div>
          </li>
        </ul>

        <p className="auth-aside__footnote">
          Sessions issue short-lived bearer tokens and automatically return here on expiry.
        </p>
      </aside>
    </div>
  );
}
