import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createAdminAccount,
  createAdminStudent,
  describeAdminError,
  isAdminAuthError,
  listAdminAccounts,
  listAdminStudents,
  setStudentObligation,
  updateAdminAccount,
  updateAdminStudent,
  type AdminAccount,
  type AdminStudent,
  type EnrollmentStatus,
} from './api/admin';
import { CopyButton } from './components/copy-button';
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

type StudentRowProps = {
  student: AdminStudent;
  onSaveProfile: (
    mssv: string,
    input: { fullName: string; faculty: string; enrollmentStatus: EnrollmentStatus },
  ) => Promise<void>;
  onSaveTuition: (mssv: string, amountVnd: string) => Promise<void>;
};

function StudentRow({ student, onSaveProfile, onSaveTuition }: StudentRowProps) {
  const [fullName, setFullName] = useState(student.fullName);
  const [faculty, setFaculty] = useState(student.faculty);
  const [enrollmentStatus, setEnrollmentStatus] = useState<EnrollmentStatus>(
    student.enrollmentStatus,
  );
  const [amountVnd, setAmountVnd] = useState(student.obligation?.amountVnd ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingTuition, setSavingTuition] = useState(false);

  useEffect(() => {
    setFullName(student.fullName);
    setFaculty(student.faculty);
    setEnrollmentStatus(student.enrollmentStatus);
    setAmountVnd(student.obligation?.amountVnd ?? '');
  }, [student]);

  const obligation = student.obligation;
  const isPaid = obligation?.status === 'PAID';

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingProfile(true);
    try {
      await onSaveProfile(student.mssv, {
        fullName: fullName.trim(),
        faculty: faculty.trim(),
        enrollmentStatus,
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTuitionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingTuition(true);
    try {
      await onSaveTuition(student.mssv, amountVnd.trim());
    } finally {
      setSavingTuition(false);
    }
  }

  return (
    <article className="admin-item" aria-label={`Student ${student.mssv}`}>
      <div className="admin-item__head">
        <div>
          <div className="admin-item__title-row">
            <h3 className="admin-item__title">{student.fullName}</h3>
            <span className="code-pill mono">{student.mssv}</span>
            <StatusBadge tone={student.enrollmentStatus === 'ACTIVE' ? 'info' : 'neutral'}>
              {student.enrollmentStatus}
            </StatusBadge>
            {obligation ? (
              <StatusBadge tone={isPaid ? 'success' : 'warning'}>
                {obligation.status} · v{obligation.version}
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral">No obligation</StatusBadge>
            )}
          </div>
          {obligation ? (
            <div className="admin-item__sub-row">
              <span className="admin-item__sub">
                {student.faculty} · Obligation ID:{' '}
                <span className="mono">{obligation.obligationId}</span>
              </span>
              <CopyButton value={obligation.obligationId} label="Obligation ID" />
            </div>
          ) : (
            <p className="admin-item__sub">{student.faculty} · No active tuition obligation yet.</p>
          )}
        </div>
        <div className="admin-metrics">
          <div className="admin-metric">
            <span className="admin-metric__label">Tuition fee</span>
            <strong className="admin-metric__value tabular">
              {obligation ? formatVnd(obligation.amountVnd) : '—'}
            </strong>
          </div>
        </div>
      </div>

      <div className="admin-student-forms">
        <form className="admin-inline-form" onSubmit={handleProfileSubmit}>
          <label className="field">
            <span className="field-label">Student full name</span>
            <input
              className="input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field-label">Faculty</span>
            <input
              className="input"
              value={faculty}
              onChange={(e) => setFaculty(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field-label">Enrollment status</span>
            <select
              className="input"
              value={enrollmentStatus}
              onChange={(e) => setEnrollmentStatus(e.target.value as EnrollmentStatus)}
            >
              <option value="ACTIVE">ACTIVE</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="GRADUATED">GRADUATED</option>
              <option value="WITHDRAWN">WITHDRAWN</option>
            </select>
          </label>
          <div className="admin-inline-form__action">
            <button type="submit" className="btn btn--secondary btn--sm" disabled={savingProfile}>
              {savingProfile ? 'Saving...' : 'Save profile'}
            </button>
          </div>
        </form>

        <form
          className="admin-inline-form admin-inline-form--compact"
          onSubmit={handleTuitionSubmit}
        >
          <label className="field">
            <span className="field-label">Open tuition amount (VND)</span>
            <input
              className="input mono tabular"
              inputMode="numeric"
              placeholder="e.g. 5500000"
              value={amountVnd}
              onChange={(e) => setAmountVnd(e.target.value)}
              disabled={isPaid}
              required
            />
          </label>
          <div className="admin-inline-form__action">
            <button
              type="submit"
              className="btn btn--primary btn--sm"
              disabled={isPaid || savingTuition}
            >
              {savingTuition ? 'Updating...' : 'Set open tuition'}
            </button>
          </div>
        </form>
      </div>

      {isPaid && (
        <p className="field-hint">
          INV-002 protected: Settled (PAID) tuition obligations cannot be modified.
        </p>
      )}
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
  const [students, setStudents] = useState<AdminStudent[]>([]);

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newAccFullName, setNewAccFullName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPostedBalanceVnd, setNewPostedBalanceVnd] = useState('0');
  const [creatingAccount, setCreatingAccount] = useState(false);

  const [newMssv, setNewMssv] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentFaculty, setNewStudentFaculty] = useState('Software Engineering');
  const [newStudentStatus, setNewStudentStatus] = useState<EnrollmentStatus>('ACTIVE');
  const [newStudentTuitionVnd, setNewStudentTuitionVnd] = useState('');
  const [creatingStudent, setCreatingStudent] = useState(false);

  const handleFailure = useCallback((error: unknown, whileUnlocked: boolean) => {
    const message = describeAdminError(error);
    if (whileUnlocked && isAdminAuthError(error)) {
      setToken(null);
      setAccounts([]);
      setStudents([]);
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
        const [nextAccounts, nextStudents] = await Promise.all([
          listAdminAccounts(activeToken),
          listAdminStudents(activeToken),
        ]);
        setAccounts(nextAccounts);
        setStudents(nextStudents);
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
      setAuthError('Enter the ADMIN_API_TOKEN to unlock the admin console.');
      return;
    }
    setUnlocking(true);
    setAuthError('');
    setBanner(null);
    try {
      const [nextAccounts, nextStudents] = await Promise.all([
        listAdminAccounts(candidate),
        listAdminStudents(candidate),
      ]);
      setToken(candidate);
      setTokenInput('');
      setAccounts(nextAccounts);
      setStudents(nextStudents);
    } catch (error) {
      handleFailure(error, false);
    } finally {
      setUnlocking(false);
    }
  }

  function handleLock() {
    setToken(null);
    setAccounts([]);
    setStudents([]);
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

  async function handleCreateStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    setCreatingStudent(true);
    setBanner(null);
    try {
      const amount = newStudentTuitionVnd.trim();
      const faculty = newStudentFaculty.trim();
      const created = await createAdminStudent(token, {
        mssv: newMssv.trim().toUpperCase(),
        fullName: newStudentName.trim(),
        ...(faculty ? { faculty } : {}),
        enrollmentStatus: newStudentStatus,
        ...(amount ? { amountVnd: amount } : {}),
      });
      setStudents((prev) => [...prev, created]);
      setNewMssv('');
      setNewStudentName('');
      setNewStudentFaculty('Software Engineering');
      setNewStudentStatus('ACTIVE');
      setNewStudentTuitionVnd('');
      setBanner({
        tone: 'success',
        message: `Registered student ${created.mssv} (${created.fullName}).`,
      });
    } catch (error) {
      handleFailure(error, true);
    } finally {
      setCreatingStudent(false);
    }
  }

  async function handleSaveStudentProfile(
    mssv: string,
    input: { fullName: string; faculty: string; enrollmentStatus: EnrollmentStatus },
  ) {
    if (!token) return;
    setBanner(null);
    try {
      const updated = await updateAdminStudent(token, mssv, input);
      setStudents((prev) =>
        prev.map((item) =>
          item.mssv === updated.mssv
            ? {
                ...item,
                fullName: updated.fullName,
                faculty: updated.faculty,
                enrollmentStatus: updated.enrollmentStatus,
                studentVersion: updated.studentVersion,
                updatedAt: updated.updatedAt,
              }
            : item,
        ),
      );
      setBanner({
        tone: 'success',
        message: `Updated student ${updated.mssv} profile (${updated.fullName}, ${updated.faculty}, ${updated.enrollmentStatus}).`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleSaveStudentTuition(mssv: string, amountVnd: string) {
    if (!token) return;
    setBanner(null);
    try {
      const updated = await setStudentObligation(token, mssv, amountVnd);
      setStudents((prev) => prev.map((item) => (item.mssv === updated.mssv ? updated : item)));
      const nextAmount = updated.obligation
        ? `${formatVnd(updated.obligation.amountVnd)} (v${updated.obligation.version})`
        : 'none';
      setBanner({
        tone: 'success',
        message: `Updated open tuition for ${updated.mssv} to ${nextAmount}.`,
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
                Bounded-Context Registry · Banking Accounts · Student Directory · Tuition
                Obligations
              </p>
            </div>
          </div>

          <div className="admin-header-actions">
            <div className="app-trust-chip">
              <ShieldCheckIcon size={15} />
              <span>Invariant-Guarded Admin APIs</span>
            </div>
            <a href="/" className="btn btn--secondary btn--sm">
              Payer Portal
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
                  <h2 className="card-title">Unlock Admin Console</h2>
                  <p className="card-subtitle">
                    Enter the configured server <span className="mono">ADMIN_API_TOKEN</span>.
                    Requests hit Banking (<span className="mono">/api/admin/v1</span>) and
                    University (<span className="mono">/university-admin</span>) directly with zero
                    cross-service joins.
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

            <div className="admin-grid">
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

              <section className="card admin-section" aria-label="University students">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Student Directory &amp; Tuition Obligations</h2>
                    <p className="card-subtitle">
                      Manage student profiles in Student Management (
                      <span className="mono">/student-admin</span>) and open tuition obligations in
                      Tuition Service (<span className="mono">/tuition-admin</span>; protects{' '}
                      <span className="mono">PAID</span> fees).
                    </p>
                  </div>
                  <StatusBadge tone="info">{students.length} students</StatusBadge>
                </div>

                <form className="admin-create-form" onSubmit={handleCreateStudent}>
                  <h3 className="admin-subhead">Add student</h3>
                  <div className="admin-create-grid">
                    <label className="field">
                      <span className="field-label">Student ID (MSSV)</span>
                      <input
                        className="input mono"
                        placeholder="e.g. 522H0099"
                        value={newMssv}
                        onChange={(e) => setNewMssv(e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Student full name</span>
                      <input
                        className="input"
                        placeholder="Tran Thi C"
                        value={newStudentName}
                        onChange={(e) => setNewStudentName(e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Faculty</span>
                      <input
                        className="input"
                        placeholder="Software Engineering"
                        value={newStudentFaculty}
                        onChange={(e) => setNewStudentFaculty(e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Enrollment status</span>
                      <select
                        className="input"
                        value={newStudentStatus}
                        onChange={(e) => setNewStudentStatus(e.target.value as EnrollmentStatus)}
                      >
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="SUSPENDED">SUSPENDED</option>
                        <option value="GRADUATED">GRADUATED</option>
                        <option value="WITHDRAWN">WITHDRAWN</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="field-label">Initial open tuition (VND, optional)</span>
                      <input
                        className="input mono tabular"
                        inputMode="numeric"
                        placeholder="Leave blank for none"
                        value={newStudentTuitionVnd}
                        onChange={(e) => setNewStudentTuitionVnd(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="admin-create-form__actions">
                    <button
                      type="submit"
                      className="btn btn--primary btn--sm"
                      disabled={creatingStudent}
                    >
                      {creatingStudent ? 'Creating...' : 'Create student'}
                    </button>
                  </div>
                </form>

                <div className="admin-list">
                  {students.length === 0 ? (
                    <p className="history-empty">No university students found.</p>
                  ) : (
                    students.map((student) => (
                      <StudentRow
                        key={student.mssv}
                        student={student}
                        onSaveProfile={handleSaveStudentProfile}
                        onSaveTuition={handleSaveStudentTuition}
                      />
                    ))
                  )}
                </div>
              </section>
            </div>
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
