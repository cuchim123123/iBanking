import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createAdminAccount,
  describeAdminError,
  isAdminAuthError,
  listAdminAccounts,
  updateAdminAccount,
  type AdminAccount,
} from './api/admin';
import {
  BankIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  LogOutIcon,
  RefreshIcon,
  ShieldCheckIcon,
} from './components/icons';
import { StatusBadge } from './components/status-badge';
import { formatVnd } from './lib/format';

type BannerState = {
  tone: 'success' | 'error';
  message: string;
};

type AccountRowProps = {
  account: AdminAccount;
  onSave: (
    customerId: string,
    input: {
      fullName: string;
      phone: string;
      email: string;
      postedBalanceVnd: string;
    },
  ) => Promise<void>;
};

function AccountRow({ account, onSave }: AccountRowProps) {
  const [fullName, setFullName] = useState(account.fullName);
  const [phone, setPhone] = useState(account.phone);
  const [email, setEmail] = useState(account.email);
  const [postedBalanceVnd, setPostedBalanceVnd] = useState(account.postedBalanceVnd);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFullName(account.fullName);
    setPhone(account.phone);
    setEmail(account.email);
    setPostedBalanceVnd(account.postedBalanceVnd);
  }, [account]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    try {
      await onSave(account.customerId, {
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        postedBalanceVnd: postedBalanceVnd.trim(),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="admin-item" aria-label={`Account ${account.username}`}>
      <div className="admin-item__head">
        <div>
          <div className="admin-item__title-row">
            <h3 className="admin-item__title">{account.fullName}</h3>
            <span className="code-pill mono">{account.username}</span>
          </div>
          <p className="admin-item__sub">
            Customer ID: <span className="mono">{account.customerId}</span>
          </p>
        </div>
        <div className="admin-metrics">
          <div className="admin-metric">
            <span className="admin-metric__label">Posted</span>
            <strong className="admin-metric__value tabular">
              {formatVnd(account.postedBalanceVnd)}
            </strong>
          </div>
          <div className="admin-metric">
            <span className="admin-metric__label">Reserved</span>
            <strong className="admin-metric__value tabular">
              {formatVnd(account.reservedVnd)}
            </strong>
          </div>
          <div className="admin-metric">
            <span className="admin-metric__label">Available</span>
            <strong className="admin-metric__value tabular">
              {formatVnd(account.availableBalanceVnd)}
            </strong>
          </div>
        </div>
      </div>

      <form className="admin-inline-form" onSubmit={handleSubmit}>
        <label className="field">
          <span className="field-label">Full name</span>
          <input
            className="input"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span className="field-label">Phone</span>
          <input
            className="input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span className="field-label">Email</span>
          <input
            className="input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span className="field-label">Posted balance (VND)</span>
          <input
            className="input mono tabular"
            inputMode="numeric"
            value={postedBalanceVnd}
            onChange={(e) => setPostedBalanceVnd(e.target.value)}
            required
          />
        </label>
        <div className="admin-inline-form__action">
          <button type="submit" className="btn btn--secondary btn--sm" disabled={saving}>
            {saving ? 'Saving...' : 'Save account'}
          </button>
        </div>
      </form>
    </article>
  );
}

export function AdminApp() {
  const [tokenInput, setTokenInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [authError, setAuthError] = useState('');
  const [banner, setBanner] = useState<BannerState | null>(null);

  const [accounts, setAccounts] = useState<AdminAccount[]>([]);

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newAccFullName, setNewAccFullName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPostedBalanceVnd, setNewPostedBalanceVnd] = useState('0');
  const [creatingAccount, setCreatingAccount] = useState(false);

  const handleFailure = useCallback((error: unknown, whileUnlocked: boolean) => {
    const message = describeAdminError(error);
    if (whileUnlocked && isAdminAuthError(error)) {
      setToken(null);
      setAccounts([]);
      setBanner(null);
      setAuthError(message);
      return;
    }
    if (!whileUnlocked) {
      setAuthError(message);
      return;
    }
    setBanner({ tone: 'error', message });
  }, []);

  const refreshAll = useCallback(
    async (activeToken: string) => {
      setRefreshing(true);
      try {
        const nextAccounts = await listAdminAccounts(activeToken);
        setAccounts(nextAccounts);
      } catch (error) {
        handleFailure(error, true);
      } finally {
        setRefreshing(false);
      }
    },
    [handleFailure],
  );

  async function handleUnlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setAuthError('Enter the ADMIN_API_TOKEN to unlock the iBanking admin console.');
      return;
    }
    setUnlocking(true);
    setAuthError('');
    setBanner(null);
    try {
      const nextAccounts = await listAdminAccounts(candidate);
      setToken(candidate);
      setTokenInput('');
      setAccounts(nextAccounts);
    } catch (error) {
      handleFailure(error, false);
    } finally {
      setUnlocking(false);
    }
  }

  function handleLock() {
    setToken(null);
    setAccounts([]);
    setBanner(null);
    setAuthError('Admin session locked.');
  }

  async function handleCreateAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    setCreatingAccount(true);
    setBanner(null);
    try {
      const created = await createAdminAccount(token, {
        username: newUsername.trim(),
        password: newPassword,
        fullName: newAccFullName.trim(),
        phone: newPhone.trim(),
        email: newEmail.trim(),
        postedBalanceVnd: newPostedBalanceVnd.trim() || '0',
      });
      setAccounts((prev) => [...prev, created]);
      setNewUsername('');
      setNewPassword('');
      setNewAccFullName('');
      setNewPhone('');
      setNewEmail('');
      setNewPostedBalanceVnd('0');
      setBanner({
        tone: 'success',
        message: `Created account "${created.username}" with posted balance ${formatVnd(created.postedBalanceVnd)}.`,
      });
    } catch (error) {
      handleFailure(error, true);
    } finally {
      setCreatingAccount(false);
    }
  }

  async function handleSaveAccount(
    customerId: string,
    input: {
      fullName: string;
      phone: string;
      email: string;
      postedBalanceVnd: string;
    },
  ) {
    if (!token) return;
    setBanner(null);
    try {
      const updated = await updateAdminAccount(token, customerId, input);
      setAccounts((prev) =>
        prev.map((item) => (item.customerId === updated.customerId ? updated : item)),
      );
      setBanner({
        tone: 'success',
        message: `Updated account "${updated.username}" (posted ${formatVnd(updated.postedBalanceVnd)}, available ${formatVnd(updated.availableBalanceVnd)}).`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__inner">
          <div className="app-brand">
            <span className="app-brand__mark">
              <BankIcon size={20} />
            </span>
            <div>
              <h1 className="app-brand__title">iBanking Admin Console</h1>
              <p className="app-brand__subtitle">
                iBanking Bounded Context · Customer Wallets &amp; Balances
              </p>
            </div>
          </div>

          <div className="admin-header-actions">
            <div className="app-trust-chip">
              <ShieldCheckIcon size={15} />
              <span>Invariant-Guarded Banking Admin API</span>
            </div>
            <a href="/" className="btn btn--secondary btn--sm">
              Payer Portal
            </a>
            <a href="/durability.html" className="btn btn--secondary btn--sm">
              Durability Testing
            </a>
            {token && (
              <>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void refreshAll(token)}
                  disabled={refreshing}
                >
                  <RefreshIcon size={15} />
                  <span>{refreshing ? 'Refreshing...' : 'Refresh data'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm admin-lock-btn"
                  onClick={handleLock}
                >
                  <LogOutIcon size={15} />
                  <span>Lock console</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        {!token ? (
          <div className="auth-stage">
            <section className="card admin-unlock-card" aria-label="Unlock admin console">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Unlock iBanking Admin Console</h2>
                  <p className="card-subtitle">
                    Enter the configured server <span className="mono">ADMIN_API_TOKEN</span>.
                    Requests hit iBanking (<span className="mono">/api/admin/v1</span>) directly.
                    University student &amp; tuition administration lives in the separate University
                    Admin Portal.
                  </p>
                </div>
              </div>

              {authError && (
                <p role="alert" className="alert alert--error">
                  {authError}
                </p>
              )}

              <form onSubmit={handleUnlock} className="admin-unlock-form">
                <label className="field">
                  <span className="field-label">Admin API token</span>
                  <div className="input-wrap">
                    <span className="input-icon">
                      <LockIcon size={16} />
                    </span>
                    <input
                      className="input input--with-icon input--with-action mono"
                      type={showSecret ? 'text' : 'password'}
                      autoComplete="off"
                      placeholder="Paste ADMIN_API_TOKEN"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      className="input-action"
                      aria-label={showSecret ? 'Hide secret characters' : 'Show secret characters'}
                      onClick={() => setShowSecret((prev) => !prev)}
                    >
                      {showSecret ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                    </button>
                  </div>
                </label>

                <button type="submit" className="btn btn--primary btn--full" disabled={unlocking}>
                  {unlocking ? 'Verifying token...' : 'Unlock Console'}
                </button>
              </form>
            </section>
          </div>
        ) : (
          <div className="dashboard admin-dashboard">
            {banner && (
              <p
                role={banner.tone === 'error' ? 'alert' : 'status'}
                className={`alert ${banner.tone === 'error' ? 'alert--error' : 'alert--success'}`}
              >
                {banner.tone === 'success' && <CheckIcon size={16} />}
                <span>{banner.message}</span>
              </p>
            )}

            <section className="card admin-section" aria-label="Banking accounts">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Banking Accounts</h2>
                  <p className="card-subtitle">
                    Create payer accounts or update contact details and posted VND balances
                    (enforces <span className="mono">posted &ge; reserved</span>).
                  </p>
                </div>
                <StatusBadge tone="info">{accounts.length} accounts</StatusBadge>
              </div>

              <form className="admin-create-form" onSubmit={handleCreateAccount}>
                <h3 className="admin-subhead">Add account</h3>
                <div className="admin-create-grid">
                  <label className="field">
                    <span className="field-label">Username</span>
                    <input
                      className="input"
                      placeholder="e.g. payer2"
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Initial password</span>
                    <input
                      className="input"
                      type="password"
                      placeholder="At least 8 characters"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Full name</span>
                    <input
                      className="input"
                      placeholder="Nguyen Van B"
                      value={newAccFullName}
                      onChange={(e) => setNewAccFullName(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Phone</span>
                    <input
                      className="input"
                      placeholder="0909123456"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Email</span>
                    <input
                      className="input"
                      type="email"
                      placeholder="payer2@example.edu.vn"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Initial balance (VND)</span>
                    <input
                      className="input mono tabular"
                      inputMode="numeric"
                      value={newPostedBalanceVnd}
                      onChange={(e) => setNewPostedBalanceVnd(e.target.value)}
                      required
                    />
                  </label>
                </div>
                <div className="admin-create-form__actions">
                  <button
                    type="submit"
                    className="btn btn--primary btn--sm"
                    disabled={creatingAccount}
                  >
                    {creatingAccount ? 'Creating...' : 'Create account'}
                  </button>
                </div>
              </form>

              <div className="admin-list">
                {accounts.length === 0 ? (
                  <p className="history-empty">No customer accounts found.</p>
                ) : (
                  accounts.map((account) => (
                    <AccountRow
                      key={account.customerId}
                      account={account}
                      onSave={handleSaveAccount}
                    />
                  ))
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      <footer className="app-footer">
        <div className="app-footer__inner">
          <span>iBanking Admin Console</span>
          <a href="/" className="footer-link">
            Return to Payer Portal
          </a>
        </div>
      </footer>
    </div>
  );
}
