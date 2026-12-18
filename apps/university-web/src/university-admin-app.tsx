import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  clearAllUniversityStudents,
  createUniversityStudent,
  deleteStudentObligation,
  deleteUniversityStudent,
  describeUniversityAdminError,
  isUniversityAdminAuthError,
  listUniversityStudents,
  markStudentObligationPaid,
  reconcileStudentSnapshots,
  setStudentObligation,
  updateUniversityStudent,
  type EnrollmentStatus,
  type ObligationTarget,
  type UniversityStudent,
} from './api/university-admin';

const STORAGE_KEY = 'ibanking_univ_admin_token';

const vndFormatter = new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
});

function formatVnd(amount: string): string {
  return vndFormatter.format(BigInt(amount));
}

type BannerState = {
  tone: 'success' | 'error';
  message: string;
};

type StudentRowProps = {
  student: UniversityStudent;
  onSaveProfile: (
    mssv: string,
    input: { fullName: string; faculty: string; enrollmentStatus: EnrollmentStatus },
  ) => Promise<void>;
  onSaveTuition: (
    mssv: string,
    amountVnd: string,
    expected: ObligationTarget | null,
  ) => Promise<void>;
  onDeleteObligation: (mssv: string, expected: ObligationTarget) => Promise<void>;
  onDeleteStudent: (mssv: string) => Promise<void>;
  onMarkObligationPaid: (mssv: string, expected: ObligationTarget) => Promise<void>;
};

function StudentRow({
  student,
  onSaveProfile,
  onSaveTuition,
  onDeleteObligation,
  onDeleteStudent,
  onMarkObligationPaid,
}: StudentRowProps) {
  const [fullName, setFullName] = useState(student.fullName);
  const [faculty, setFaculty] = useState(student.faculty);
  const [enrollmentStatus, setEnrollmentStatus] = useState<EnrollmentStatus>(
    student.enrollmentStatus,
  );
  const [amountVnd, setAmountVnd] = useState(student.obligation?.amountVnd ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingTuition, setSavingTuition] = useState(false);
  const [deletingObligation, setDeletingObligation] = useState(false);
  const [deletingStudent, setDeletingStudent] = useState(false);
  const [markingPaid, setMarkingPaid] = useState(false);

  useEffect(() => {
    setFullName(student.fullName);
    setFaculty(student.faculty);
    setEnrollmentStatus(student.enrollmentStatus);
    setAmountVnd(student.obligation?.amountVnd ?? '');
  }, [student]);

  const obligation = student.obligation;
  const target = obligation
    ? { obligationId: obligation.obligationId, version: obligation.version }
    : null;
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
      await onSaveTuition(student.mssv, amountVnd.trim(), isPaid ? null : target);
    } finally {
      setSavingTuition(false);
    }
  }

  async function handleMarkPaidClick() {
    if (!target) return;
    setMarkingPaid(true);
    try {
      await onMarkObligationPaid(student.mssv, target);
    } finally {
      setMarkingPaid(false);
    }
  }

  async function handleDeleteObligationClick() {
    if (!target) return;
    if (!window.confirm(`Delete tuition obligation for ${student.mssv}?`)) return;
    setDeletingObligation(true);
    try {
      await onDeleteObligation(student.mssv, target);
    } finally {
      setDeletingObligation(false);
    }
  }

  async function handleDeleteStudentClick() {
    if (!window.confirm(`Permanently remove student ${student.mssv} (${student.fullName})?`))
      return;
    setDeletingStudent(true);
    try {
      await onDeleteStudent(student.mssv);
    } finally {
      setDeletingStudent(false);
    }
  }

  return (
    <article className="admin-item" aria-label={`Student ${student.mssv}`}>
      <div className="admin-item__head">
        <div>
          <div className="admin-item__title-row">
            <h3 className="admin-item__title">{student.fullName}</h3>
            <span className="code-pill mono">{student.mssv}</span>
            <span
              className={`status-badge ${student.enrollmentStatus === 'ACTIVE' ? 'status-badge--info' : 'status-badge--neutral'}`}
            >
              {student.enrollmentStatus}
            </span>
            {obligation ? (
              <span
                className={`status-badge ${isPaid ? 'status-badge--success' : 'status-badge--warning'}`}
              >
                {obligation.status} · v{obligation.version}
              </span>
            ) : (
              <span className="status-badge status-badge--neutral">No obligation</span>
            )}
          </div>
          {obligation ? (
            <p className="admin-item__sub">
              {student.faculty} · Obligation ID:{' '}
              <span className="mono">{obligation.obligationId}</span>
            </p>
          ) : (
            <p className="admin-item__sub">{student.faculty}</p>
          )}
        </div>
        <div className="admin-metric">
          <span className="admin-metric__label">Tuition fee</span>
          <strong className="admin-metric__value tabular">
            {obligation ? formatVnd(obligation.amountVnd) : '—'}
          </strong>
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
            <span className="field-label">
              {obligation ? 'Tuition amount (VND)' : 'Add tuition amount (VND)'}
            </span>
            <input
              className="input mono tabular"
              inputMode="numeric"
              placeholder="e.g. 5500000"
              value={amountVnd}
              onChange={(e) => setAmountVnd(e.target.value)}
              required
            />
          </label>
          <div className="admin-inline-form__action">
            <button type="submit" className="btn btn--primary btn--sm" disabled={savingTuition}>
              {savingTuition
                ? 'Updating...'
                : isPaid
                  ? 'Add new obligation'
                  : obligation
                    ? 'Set open tuition'
                    : 'Add obligation'}
            </button>
            {obligation && !isPaid && (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => void handleDeleteObligationClick()}
                disabled={deletingObligation}
              >
                {deletingObligation ? 'Removing...' : 'Remove obligation'}
              </button>
            )}
            {obligation && !isPaid && (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => void handleMarkPaidClick()}
                disabled={markingPaid}
              >
                {markingPaid ? 'Saving...' : 'Set PAID'}
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="admin-item__actions">
        <button
          type="button"
          className="btn btn--danger btn--sm"
          onClick={() => void handleDeleteStudentClick()}
          disabled={deletingStudent}
        >
          {deletingStudent ? 'Removing student...' : 'Remove student'}
        </button>
      </div>
    </article>
  );
}

export function UniversityAdminApp() {
  const [tokenInput, setTokenInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reconcilingSnapshots, setReconcilingSnapshots] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [authError, setAuthError] = useState('');
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [students, setStudents] = useState<UniversityStudent[]>([]);
  const [selectedMssv, setSelectedMssv] = useState<string>('');

  const [newMssv, setNewMssv] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentFaculty, setNewStudentFaculty] = useState('Software Engineering');
  const [newStudentStatus, setNewStudentStatus] = useState<EnrollmentStatus>('ACTIVE');
  const [newStudentTuitionVnd, setNewStudentTuitionVnd] = useState('');
  const [creatingStudent, setCreatingStudent] = useState(false);

  const handleFailure = useCallback((error: unknown, whileUnlocked: boolean) => {
    const message = describeUniversityAdminError(error);
    if (whileUnlocked && isUniversityAdminAuthError(error)) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
      setToken(null);
      setStudents([]);
      setSelectedMssv('');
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

  const refreshStudents = useCallback(
    async (activeToken: string) => {
      setRefreshing(true);
      try {
        const nextStudents = await listUniversityStudents(activeToken);
        setStudents(nextStudents);
        setSelectedMssv((prev) => {
          if (prev && nextStudents.some((s) => s.mssv === prev)) return prev;
          return nextStudents.length > 0 ? nextStudents[0]!.mssv : '';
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
        listUniversityStudents(savedToken)
          .then((nextStudents) => {
            setToken(savedToken);
            setStudents(nextStudents);
            if (nextStudents.length > 0) {
              setSelectedMssv(nextStudents[0]!.mssv);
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
      const nextStudents = await listUniversityStudents(candidate);
      setToken(candidate);
      setTokenInput('');
      setStudents(nextStudents);
      if (nextStudents.length > 0) {
        setSelectedMssv(nextStudents[0]!.mssv);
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
    setStudents([]);
    setSelectedMssv('');
    setBanner(null);
    setAuthError('Session locked.');
  }

  async function handleCreateStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    setCreatingStudent(true);
    setBanner(null);
    try {
      const amount = newStudentTuitionVnd.trim();
      const faculty = newStudentFaculty.trim();
      const created = await createUniversityStudent(token, {
        mssv: newMssv.trim().toUpperCase(),
        fullName: newStudentName.trim(),
        ...(faculty ? { faculty } : {}),
        enrollmentStatus: newStudentStatus,
        ...(amount ? { amountVnd: amount } : {}),
      });
      setStudents((prev) => [...prev, created]);
      setSelectedMssv(created.mssv);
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
      const updated = await updateUniversityStudent(token, mssv, input);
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
        message: `Updated student ${updated.mssv} profile.`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleSaveStudentTuition(
    mssv: string,
    amountVnd: string,
    expected: ObligationTarget | null,
  ) {
    if (!token) return;
    setBanner(null);
    try {
      const updated = await setStudentObligation(token, mssv, amountVnd, expected);
      setStudents((prev) =>
        prev.map((item) =>
          item.mssv === updated.mssv ? { ...item, obligation: updated.obligation } : item,
        ),
      );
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

  async function handleDeleteStudentObligation(mssv: string, expected: ObligationTarget) {
    if (!token) return;
    setBanner(null);
    try {
      await deleteStudentObligation(token, mssv, expected);
      setStudents((prev) =>
        prev.map((item) => (item.mssv === mssv ? { ...item, obligation: null } : item)),
      );
      setBanner({
        tone: 'success',
        message: `Removed tuition obligation for student ${mssv}.`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleMarkStudentObligationPaid(mssv: string, expected: ObligationTarget) {
    if (!token) return;
    setBanner(null);
    try {
      const updated = await markStudentObligationPaid(token, mssv, expected);
      setStudents((prev) =>
        prev.map((item) =>
          item.mssv === updated.mssv ? { ...item, obligation: updated.obligation } : item,
        ),
      );
      setBanner({
        tone: 'success',
        message: `Marked obligation for ${updated.mssv} as PAID.`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleDeleteStudent(mssv: string) {
    if (!token) return;
    setBanner(null);
    try {
      await deleteUniversityStudent(token, mssv);
      const remaining = students.filter((item) => item.mssv !== mssv);
      setStudents(remaining);
      setSelectedMssv(remaining.length > 0 ? remaining[0]!.mssv : '');
      setBanner({
        tone: 'success',
        message: `Removed student ${mssv}.`,
      });
    } catch (error) {
      handleFailure(error, true);
    }
  }

  async function handleClearAllStudents() {
    if (!token) return;
    if (!window.confirm('Are you sure you want to remove ALL students and obligations?')) return;
    setClearingAll(true);
    setBanner(null);
    try {
      await clearAllUniversityStudents(token);
      setStudents([]);
      setSelectedMssv('');
      setBanner({
        tone: 'success',
        message: 'All university students and obligations have been cleared.',
      });
    } catch (error) {
      handleFailure(error, true);
    } finally {
      setClearingAll(false);
    }
  }

  async function handleReconcileSnapshots() {
    if (!token) return;
    setBanner(null);
    setReconcilingSnapshots(true);
    try {
      const summary = await reconcileStudentSnapshots(token);
      await refreshStudents(token);
      setBanner({
        tone: 'success',
        message: `Reconciled student snapshots: fetched ${summary.fetched}, applied ${summary.applied}, stale skipped ${summary.staleSkipped}.`,
      });
    } catch (error) {
      handleFailure(error, true);
    } finally {
      setReconcilingSnapshots(false);
    }
  }

  const selectedStudent = students.find((s) => s.mssv === selectedMssv);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__inner">
          <div className="app-brand">
            <span className="app-brand__mark" aria-hidden="true">
              U
            </span>
            <div>
              <h1 className="app-brand__title">University Admin Portal</h1>
              <p className="app-brand__subtitle">Student &amp; Tuition Management</p>
            </div>
          </div>

          <div className="header-actions">
            {token && (
              <>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void handleReconcileSnapshots()}
                  disabled={reconcilingSnapshots}
                >
                  {reconcilingSnapshots ? 'Reconciling...' : 'Reconcile snapshots'}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void refreshStudents(token)}
                  disabled={refreshing}
                >
                  {refreshing ? 'Refreshing...' : 'Refresh'}
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={handleLock}>
                  Lock console
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        {!token ? (
          <div className="auth-stage">
            <section className="card" aria-label="Unlock university admin portal">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Unlock University Admin Portal</h2>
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
                    <input
                      className="input input--with-action mono"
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
                      onClick={() => setShowSecret((prev) => !prev)}
                    >
                      {showSecret ? 'Hide' : 'Show'}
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
          <div className="dashboard">
            {banner && (
              <p
                role={banner.tone === 'error' ? 'alert' : 'status'}
                className={`alert ${banner.tone === 'error' ? 'alert--error' : 'alert--success'}`}
              >
                {banner.message}
              </p>
            )}

            <section className="card" aria-label="University students">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Students &amp; Tuition Obligations</h2>
                  <p className="card-subtitle">
                    Manage student enrollment and tuition obligations.
                  </p>
                </div>
                <span className="status-badge status-badge--info">{students.length} students</span>
              </div>

              <form className="admin-create-form" onSubmit={handleCreateStudent}>
                <h3 className="admin-subhead">Register student</h3>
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

              <div className="admin-selector-wrap">
                <label className="field-label" htmlFor="student-selector">
                  Select student to view / edit
                </label>
                <div className="admin-selector-row">
                  <select
                    id="student-selector"
                    aria-label="Select student"
                    className="input"
                    value={selectedMssv}
                    onChange={(e) => setSelectedMssv(e.target.value)}
                  >
                    <option value="">-- Choose a student ({students.length}) --</option>
                    {students.map((s) => (
                      <option key={s.mssv} value={s.mssv}>
                        {s.mssv} — {s.fullName} ({s.obligation ? s.obligation.status : 'No fee'})
                      </option>
                    ))}
                  </select>
                  {students.length > 0 && (
                    <button
                      type="button"
                      className="btn btn--danger btn--sm"
                      onClick={() => void handleClearAllStudents()}
                      disabled={clearingAll}
                    >
                      {clearingAll ? 'Clearing...' : 'Clear all students'}
                    </button>
                  )}
                </div>
              </div>

              <div className="admin-list">
                {selectedStudent ? (
                  <StudentRow
                    key={selectedStudent.mssv}
                    student={selectedStudent}
                    onSaveProfile={handleSaveStudentProfile}
                    onSaveTuition={handleSaveStudentTuition}
                    onDeleteObligation={handleDeleteStudentObligation}
                    onDeleteStudent={handleDeleteStudent}
                    onMarkObligationPaid={handleMarkStudentObligationPaid}
                  />
                ) : (
                  <p className="empty-state">
                    {students.length === 0
                      ? 'No university students registered.'
                      : 'Select a student from the dropdown to view and manage details.'}
                  </p>
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      <footer className="app-footer">
        <div className="app-footer__inner">
          <span>University Admin Portal</span>
          <span>External Tuition &amp; Student Management</span>
        </div>
      </footer>
    </div>
  );
}
