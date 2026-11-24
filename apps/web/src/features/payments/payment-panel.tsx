import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SsePaymentUpdatedPayload } from '@ibanking/contracts/sse';
import { PAYMENT_TERMS } from '@ibanking/contracts/payment-terms';
import { uuidv7 } from '@ibanking/contracts/uuid';
import {
  describeError,
  initiatePayment,
  isOtpReissueRequiredError,
  isUnauthorizedError,
  paymentStatus,
  reissueOtp,
  shouldRefreshStatusOnVerifyError,
  verifyOtp,
} from '../../api/banking';
import { CopyButton } from '../../components/copy-button';
import { ClockIcon, MailIcon, RefreshIcon } from '../../components/icons';
import { PaymentStepper, type PaymentStep } from '../../components/payment-stepper';
import { StatusBadge, type BadgeTone } from '../../components/status-badge';
import { useCountdown } from '../../hooks/use-countdown';

type PaymentStatusSnapshot = Awaited<ReturnType<typeof paymentStatus>>;

const FALLBACK_SYNC_INTERVAL_MS = 1_500;

function statusMessage(current: PaymentStatusSnapshot): string {
  switch (current.status) {
    case 'SUCCEEDED':
      return 'Payment completed successfully. Receipt has been queued for email delivery.';
    case 'PROCESSING':
      return 'Payment authorized. Processing settlement with University...';
    case 'FAILED':
      return current.failureCode ? `Payment failed (${current.failureCode}).` : 'Payment failed.';
    case 'EXPIRED':
      return 'Verification code expired. Start a fresh attempt.';
    default:
      return '';
  }
}

function deliveryBadge(deliveryStatus: PaymentStatusSnapshot['deliveryStatus']): {
  label: string;
  tone: BadgeTone;
} {
  switch (deliveryStatus) {
    case 'ACCEPTED_BY_SMTP':
      return { label: 'SMTP Delivered', tone: 'success' };
    case 'FAILED':
      return { label: 'Email Failed', tone: 'danger' };
    case 'UNKNOWN':
      return { label: 'Delivery Unconfirmed', tone: 'warning' };
    default:
      return { label: 'Email Requested', tone: 'info' };
  }
}

function paymentStatusTone(status: PaymentStatusSnapshot['status']): BadgeTone {
  switch (status) {
    case 'SUCCEEDED':
      return 'success';
    case 'PROCESSING':
      return 'info';
    case 'FAILED':
    case 'EXPIRED':
      return 'danger';
    default:
      return 'warning';
  }
}

export function PaymentPanel({
  token,
  invoiceId,
  studentId,
  onStatus,
  onSessionExpired,
  ssePaymentUpdate = null,
  fallbackSync = false,
}: {
  token: string;
  invoiceId: string;
  studentId: string;
  onStatus(status: PaymentStatusSnapshot['status']): Promise<void>;
  onSessionExpired?(): void;
  ssePaymentUpdate?: SsePaymentUpdatedPayload | null;
  fallbackSync?: boolean;
}) {
  const [attempt, setAttempt] = useState<Awaited<ReturnType<typeof initiatePayment>> | null>(null);
  const [status, setStatus] = useState<PaymentStatusSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [reissueNeeded, setReissueNeeded] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const issueKey = useRef<string | null>(null);
  const reissueKey = useRef<string | null>(null);
  const verifyKey = useRef<{ otp: string; key: string } | null>(null);
  const onStatusRef = useRef(onStatus);
  const onSessionExpiredRef = useRef(onSessionExpired);
  const lastReportedStatusRef = useRef<PaymentStatusSnapshot['status'] | null>(null);
  const dismissedPaymentIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    onStatusRef.current = onStatus;
    onSessionExpiredRef.current = onSessionExpired;
  }, [onStatus, onSessionExpired]);

  async function run(work: () => Promise<void>) {
    setPending(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      if (isUnauthorizedError(failure)) {
        onSessionExpiredRef.current?.();
        return;
      }
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = (issueKey.current ??= uuidv7());
    void run(async () => {
      const pendingAttempt = await initiatePayment(token, invoiceId, studentId, key);
      lastReportedStatusRef.current = 'PENDING_OTP';
      setAttempt(pendingAttempt);
      setMessage('Check your email for the verification code.');
    });
  }

  async function applySnapshot(current: PaymentStatusSnapshot, notifyParent: boolean) {
    setStatus(current);
    setMessage(
      current.status === 'PENDING_OTP'
        ? 'Check your email for the verification code.'
        : statusMessage(current),
    );
    if (notifyParent || lastReportedStatusRef.current !== current.status) {
      lastReportedStatusRef.current = current.status;
      await onStatusRef.current(current.status);
    }
  }

  async function refresh(paymentId: string, notifyParent = true) {
    const current = await paymentStatus(token, paymentId);
    await applySnapshot(current, notifyParent);
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!attempt) return;
    const otp = String(new FormData(event.currentTarget).get('otp'));
    if (verifyKey.current?.otp !== otp) verifyKey.current = { otp, key: uuidv7() };
    const key = verifyKey.current.key;
    void run(async () => {
      try {
        await verifyOtp(token, attempt.paymentId, otp, key);
      } catch (failure) {
        if (isOtpReissueRequiredError(failure)) {
          verifyKey.current = null;
          setReissueNeeded(true);
        } else if (shouldRefreshStatusOnVerifyError(failure)) {
          await refresh(attempt.paymentId, true).catch(() => undefined);
        }
        throw failure;
      }
      verifyKey.current = null;
      setReissueNeeded(false);
      setMessage('Payment authorized. Processing settlement with University...');
      await refresh(attempt.paymentId, true);
    });
  }

  function handleReissue() {
    if (!attempt) return;
    const key = (reissueKey.current ??= uuidv7());
    void run(async () => {
      const nextAttempt = await reissueOtp(token, attempt.paymentId, key);
      reissueKey.current = null;
      verifyKey.current = null;
      setReissueNeeded(false);
      setAttempt(nextAttempt);
      setStatus((prev) => ({
        status: 'PENDING_OTP',
        deliveryStatus: 'REQUESTED',
        otpExpiresAt: nextAttempt.otpExpiresAt,
        ...(prev?.failureCode ? { failureCode: prev.failureCode } : {}),
      }));
      setMessage('A new verification code has been emailed to you.');
    });
  }

  useEffect(() => {
    if (!ssePaymentUpdate || ssePaymentUpdate.invoiceId !== invoiceId) {
      return;
    }
    if (dismissedPaymentIdsRef.current.has(ssePaymentUpdate.paymentId)) {
      return;
    }

    if (!attempt) {
      if (ssePaymentUpdate.status !== 'PENDING_OTP' && ssePaymentUpdate.status !== 'PROCESSING') {
        return;
      }
      setAttempt({
        paymentId: ssePaymentUpdate.paymentId,
        status: 'PENDING_OTP',
        otpExpiresAt: ssePaymentUpdate.otpExpiresAt ?? new Date().toISOString(),
      });
    } else if (attempt.paymentId !== ssePaymentUpdate.paymentId) {
      return;
    }

    const nextSnapshot: PaymentStatusSnapshot = {
      status: ssePaymentUpdate.status,
      deliveryStatus: ssePaymentUpdate.deliveryStatus,
      ...(ssePaymentUpdate.failureCode ? { failureCode: ssePaymentUpdate.failureCode } : {}),
      ...(ssePaymentUpdate.completedAt ? { completedAt: ssePaymentUpdate.completedAt } : {}),
    };
    setStatus(nextSnapshot);
    setMessage(
      nextSnapshot.status === 'PENDING_OTP'
        ? 'Check your email for the verification code.'
        : statusMessage(nextSnapshot),
    );
    if (lastReportedStatusRef.current !== nextSnapshot.status) {
      lastReportedStatusRef.current = nextSnapshot.status;
      void onStatusRef.current(nextSnapshot.status);
    }
  }, [attempt, invoiceId, ssePaymentUpdate]);

  useEffect(() => {
    const paymentId = attempt?.paymentId;
    const needsFallbackSync =
      fallbackSync &&
      Boolean(paymentId) &&
      (status?.status === 'PROCESSING' ||
        (status?.status === 'PENDING_OTP' && status.deliveryStatus === 'REQUESTED'));
    if (!paymentId || !needsFallbackSync) return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;

    const scheduleNext = () => {
      if (!cancelled) {
        timerId = setTimeout(() => void reconcile(), FALLBACK_SYNC_INTERVAL_MS);
      }
    };

    const reconcile = async () => {
      try {
        const current = await paymentStatus(token, paymentId);
        if (cancelled) return;
        const previous = lastReportedStatusRef.current;
        setStatus(current);
        setMessage(
          current.status === 'PENDING_OTP'
            ? 'Check your email for the verification code.'
            : statusMessage(current),
        );
        if (previous !== current.status) {
          lastReportedStatusRef.current = current.status;
          await onStatusRef.current(current.status);
        }
        if (
          current.status === 'PROCESSING' ||
          (current.status === 'PENDING_OTP' && current.deliveryStatus === 'REQUESTED')
        ) {
          scheduleNext();
        }
      } catch (failure) {
        if (cancelled) return;
        if (isUnauthorizedError(failure)) {
          onSessionExpiredRef.current?.();
          return;
        }
        scheduleNext();
      }
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== undefined) clearTimeout(timerId);
    };
  }, [attempt?.paymentId, fallbackSync, status?.status, status?.deliveryStatus, token]);

  const awaiting = !status || status.status === 'PENDING_OTP';
  const isSettling = status?.status === 'PROCESSING';
  const isTerminalFailure = status?.status === 'EXPIRED' || status?.status === 'FAILED';
  const activeStep: PaymentStep = !attempt ? 1 : awaiting || status?.status === 'EXPIRED' ? 2 : 3;
  const terminalOutcome =
    status?.status === 'SUCCEEDED' || status?.status === 'FAILED' || status?.status === 'EXPIRED'
      ? status.status
      : undefined;

  const effectiveOtpExpiresAt = status?.otpExpiresAt ?? attempt?.otpExpiresAt;
  const countdown = useCountdown(effectiveOtpExpiresAt, Boolean(attempt) && awaiting);
  const delivery = status ? deliveryBadge(status.deliveryStatus) : null;

  function resetAttempt() {
    if (attempt) {
      dismissedPaymentIdsRef.current.add(attempt.paymentId);
    }
    setAttempt(null);
    setStatus(null);
    setReissueNeeded(false);
    setMessage('');
    setError('');
    issueKey.current = null;
    reissueKey.current = null;
    verifyKey.current = null;
    lastReportedStatusRef.current = null;
  }

  return (
    <section aria-label="Payment authorization" className="payment-section">
      <PaymentStepper activeStep={activeStep} terminalOutcome={terminalOutcome} />

      {!attempt ? (
        <form onSubmit={start} className="terms-box">
          <label className="terms-check">
            <input type="checkbox" required />
            <span>{PAYMENT_TERMS}</span>
          </label>
          <button type="submit" className="btn btn--primary btn--full" disabled={pending}>
            {pending && <span className="spinner" aria-hidden="true" />}
            {!pending && <MailIcon size={16} />}
            <span>{pending ? 'Requesting code…' : 'Email verification code'}</span>
          </button>
        </form>
      ) : (
        <>
          {awaiting && (
            <div className="otp-card">
              <div className="otp-card__meta">
                <div className="invoice-meta__id-row">
                  <span className="code-pill" title="Payment Attempt ID">
                    Attempt: {attempt.paymentId}
                  </span>
                  <CopyButton value={attempt.paymentId} label="Copy payment attempt ID" />
                </div>
                <StatusBadge
                  tone={
                    countdown.isExpired
                      ? 'warning'
                      : countdown.remainingSeconds <= 60
                        ? 'warning'
                        : 'info'
                  }
                >
                  <ClockIcon size={12} />
                  <span className="tabular">
                    {countdown.isExpired
                      ? 'Code window elapsed'
                      : `Expires in ${countdown.formatted}`}
                  </span>
                </StatusBadge>
              </div>

              <form onSubmit={verify} className="otp-form">
                <div className="field">
                  <label htmlFor="otp-code-input" className="field-label">
                    Verification code
                  </label>
                  <input
                    id="otp-code-input"
                    name="otp"
                    className="input otp-input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    placeholder="000000"
                    required
                  />
                </div>
                <button type="submit" className="btn btn--primary" disabled={pending}>
                  {pending && <span className="spinner" aria-hidden="true" />}
                  {pending ? 'Verifying…' : 'Verify code'}
                </button>
                <button
                  type="button"
                  className={reissueNeeded ? 'btn btn--primary' : 'btn btn--secondary'}
                  disabled={pending}
                  onClick={handleReissue}
                >
                  <MailIcon size={15} />
                  <span>Resend verification code</span>
                </button>
              </form>

              <div className="otp-helper">
                <span>Enter the 6-digit single-use code sent to your account email.</span>
                <a href="http://localhost:8025/" target="_blank" rel="noopener noreferrer">
                  Open local Mailpit inbox
                </a>
              </div>
            </div>
          )}

          {status && (
            <div className="status-panel">
              <div className="status-panel__top">
                <p className="payment-status-line">
                  Payment status:{' '}
                  <strong>{status.status.replaceAll('_', ' ').toLowerCase()}</strong>
                  {isSettling && ' ⏳ (settling asynchronously with University...)'}
                </p>
                <div className="payment-actions">
                  <StatusBadge tone={paymentStatusTone(status.status)} pulse={isSettling}>
                    {status.status.replaceAll('_', ' ')}
                  </StatusBadge>
                  {delivery && <StatusBadge tone={delivery.tone}>{delivery.label}</StatusBadge>}
                </div>
              </div>

              {(isSettling || status.status === 'SUCCEEDED' || status.status === 'FAILED') && (
                <div className="settlement-track" aria-label="Settlement stages">
                  <div className="settlement-stage settlement-stage--done">1. Wallet Hold</div>
                  <div
                    className={`settlement-stage ${
                      status.status === 'PROCESSING'
                        ? 'settlement-stage--active'
                        : status.status === 'SUCCEEDED'
                          ? 'settlement-stage--done'
                          : 'settlement-stage--released'
                    }`}
                  >
                    2. University Confirmation
                  </div>
                  <div
                    className={`settlement-stage ${
                      status.status === 'SUCCEEDED'
                        ? 'settlement-stage--done'
                        : status.status === 'FAILED'
                          ? 'settlement-stage--released'
                          : ''
                    }`}
                  >
                    {status.status === 'FAILED' ? '3. Hold Released' : '3. Ledger Captured'}
                  </div>
                </div>
              )}

              {status.deliveryStatus === 'FAILED' && (
                <p role="alert" className="alert alert--error">
                  Verification email could not be delivered. Wait until this attempt expires to
                  start a fresh attempt.
                </p>
              )}
              {status.deliveryStatus === 'UNKNOWN' && (
                <p className="alert alert--warning">
                  Email delivery is unconfirmed. Check your inbox.
                </p>
              )}
            </div>
          )}

          <div className="payment-actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={pending}
              onClick={() => void run(() => refresh(attempt.paymentId, true))}
            >
              <RefreshIcon size={15} />
              <span>Refresh payment status</span>
            </button>
            {isTerminalFailure && (
              <button
                type="button"
                className="btn btn--primary"
                disabled={pending}
                onClick={resetAttempt}
              >
                Start a fresh attempt
              </button>
            )}
          </div>
        </>
      )}

      {message && (
        <p
          role="status"
          className={`alert ${
            status?.status === 'SUCCEEDED'
              ? 'alert--success'
              : status?.status === 'FAILED' || status?.status === 'EXPIRED'
                ? 'alert--warning'
                : 'alert--info'
          }`}
        >
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="alert alert--error">
          {error}
        </p>
      )}
    </section>
  );
}
