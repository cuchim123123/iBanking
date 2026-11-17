import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  clearAllAdminAccounts,
  createAdminAccount,
  deleteAdminAccount,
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

const STORAGE_KEY = 'ibanking_admin_token';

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
  onDelete: (customerId: string) => Promise<void>;
};

function AccountRow({ account, onSave, onDelete }: AccountRowProps) {
  const [fullName, setFullName] = useState(account.fullName);
  const [phone, setPhone] = useState(account.phone);
  const [email, setEmail] = useState(account.email);
  const [postedBalanceVnd, setPostedBalanceVnd] = useState(account.postedBalanceVnd);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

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

  async function handleDeleteClick() {
    if (!window.confirm(`Permanently remove customer account "${account.username}"?`)) return;
    setDeleting(true);
    try {
      await onDelete(account.customerId);
    } finally {
      setDeleting(false);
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

      <div className="admin-item__actions">
        <button
          type="button"
          className="btn btn--danger btn--sm"
          onClick={() => void handleDeleteClick()}
          disabled={deleting}
        >
          {deleting ? 'Removing account...' : 'Remove account'}
        </button>
      </div>
    </article>
  );
}

export function AdminApp() {
  const [tokenInput, setTokenInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [authError, setAuthError] = useState('');
  const [banner, setBanner] = useState<BannerState | null>(null);

  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');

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
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
      setToken(null);
      setAccounts([]);
      setSelectedCustomerId('');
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
        setSelectedCustomerId((prev) => {
          if (prev && nextAccounts.some((a) => a.customerId === prev)) return prev;
          return nextAccounts.length > 0 ? nextAccounts[0]!.customerId : '';
        });
      } catch (error) {
        handleFailure(error, true);
      } finally {
        setRefreshing(false);
      }
    },
    [handleFailure],
  );

  useEffect(() => {
    try {
      const savedToken = localStorage.getItem(STORAGE_KEY);
      if (savedToken) {
        setUnlocking(true);
        listAdminAccounts(savedToken)
          .then((nextAccounts) => {
            setToken(savedToken);
            setAccounts(nextAccounts);
            if (nextAccounts.length > 0) {
              setSelectedCustomerId(nextAccounts[0]!.customerId);
            }
          })
          .catch(() => {
            localStorage.removeItem(STORAGE_KEY);
          })
          .finally(() => {
            setUnlocking(false);
          });
      }
    } catch {
      // ignore
    }
  }, []);

  async function handleUnlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setAuthError('Enter ADMIN_API_TOKEN.');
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
      if (nextAccounts.length > 0) {
        setSelectedCustomerId(nextAccounts[0]!.customerId);
      }
      try {
        localStorage.setItem(STORAGE_KEY, candidate);
      } catch {
        // ignore
      }
    } catch (error) {
      handleFailure(error, false);
    } finally {
      setUnlocking(false);
    }
  }

  function handleLock() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setToken(null);
    setAccounts([]);
    setSelectedCustomerId('');
    setBanner(null);
    setAuthError('Session locked.');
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
      setSelectedCustomerId(created.customerId);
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
        message: `Updated account "${updated.username}".`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleDeleteAccount(customerId: string) {
    if (!token) return;
    setBanner(null);
    try {
      await deleteAdminAccount(token, customerId);
      const remaining = accounts.filter((item) => item.customerId !== customerId);
      setAccounts(remaining);
      setSelectedCustomerId(remaining.length > 0 ? remaining[0]!.customerId : '');
      setBanner({
        tone: 'success',
        message: 'Account removed.',
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleClearAllAccounts() {
    if (!token) return;
    if (!window.confirm('Are you sure you want to remove ALL customer accounts?')) return;
    setClearingAll(true);
    setBanner(null);
    try {
      await clearAllAdminAccounts(token);
      setAccounts([]);
      setSelectedCustomerId('');
      setBanner({
        tone: 'success',
        message: 'All customer accounts have been cleared.',
      });
    } catch (error) {
      handleFailure(error, true);
    } finally {
      setClearingAll(false);
    }
  }

  const selectedAccount = accounts.find((a) => a.customerId === selectedCustomerId);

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
              <p className="app-brand__subtitle">Customer Account Management</p>
            </div>
          </div>

          <div className="admin-header-actions">
            <div className="app-trust-chip">
              <ShieldCheckIcon size={15} />
              <span>Admin Console</span>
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
                  <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm admin-lock-btn"
                  onClick={handleLock}
                >
                  <LogOutIcon size={15} />
                  <span>Lock</span>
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
                  <p className="card-subtitle">Enter ADMIN_API_TOKEN to proceed.</p>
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
                  <p className="card-subtitle">Customer Wallets &amp; Balances</p>
                </div>
                <StatusBadge tone="info">{accounts.length} accounts</StatusBadge>
              </div>

              <form className="admin-create-form" onSubmit={handleCreateAccount}>
                <h3 className="admin-subhead">Register customer account</h3>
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

              <div className="admin-selector-wrap">
                <label className="field-label" htmlFor="account-selector">
                  Select customer account to view / edit
                </label>
                <div className="admin-selector-row">
                  <select
                    id="account-selector"
                    aria-label="Select account"
                    className="input"
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                  >
                    <option value="">-- Choose an account ({accounts.length}) --</option>
                    {accounts.map((a) => (
                      <option key={a.customerId} value={a.customerId}>
                        {a.username} — {a.fullName}
                      </option>
                    ))}
                  </select>
                  {accounts.length > 0 && (
                    <button
                      type="button"
                      className="btn btn--danger btn--sm"
                      onClick={() => void handleClearAllAccounts()}
                      disabled={clearingAll}
                    >
                      {clearingAll ? 'Clearing...' : 'Clear all accounts'}
                    </button>
                  )}
                </div>
              </div>

              <div className="admin-list">
                {selectedAccount ? (
                  <AccountRow
                    key={selectedAccount.customerId}
                    account={selectedAccount}
                    onSave={handleSaveAccount}
                    onDelete={handleDeleteAccount}
                  />
                ) : (
                  <p className="history-empty">
                    {accounts.length === 0
                      ? 'No customer accounts found.'
                      : 'Select an account from the dropdown to view and manage details.'}
                  </p>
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
