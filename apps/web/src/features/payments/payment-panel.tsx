import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PAYMENT_TERMS } from '@ibanking/contracts/payment-terms';
import {
  describeError,
  initiatePayment,
  isUnauthorizedError,
  paymentStatus,
  shouldRefreshStatusOnVerifyError,
  verifyOtp,
} from '../../api/banking';

type PaymentStatusSnapshot = Awaited<ReturnType<typeof paymentStatus>>;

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

export function PaymentPanel({
  token,
  invoiceId,
  studentId,
  onStatus,
  onSessionExpired,
}: {
  token: string;
  invoiceId: string;
  studentId: string;
  onStatus(status: PaymentStatusSnapshot['status']): Promise<void>;
  onSessionExpired?(): void;
}) {
  const [attempt, setAttempt] = useState<Awaited<ReturnType<typeof initiatePayment>> | null>(null);
  const [status, setStatus] = useState<PaymentStatusSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const issueKey = useRef<string | null>(null);
  const verifyKey = useRef<{ otp: string; key: string } | null>(null);
  const onStatusRef = useRef(onStatus);
  const onSessionExpiredRef = useRef(onSessionExpired);
  const lastReportedStatusRef = useRef<PaymentStatusSnapshot['status'] | null>(null);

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
    const key = (issueKey.current ??= crypto.randomUUID());
    void run(async () => {
      const pendingAttempt = await initiatePayment(token, invoiceId, studentId, key);
      lastReportedStatusRef.current = 'PENDING_OTP';
      setAttempt(pendingAttempt);
      setMessage('Check your email for the verification code.');
    });
  }

  async function applySnapshot(current: PaymentStatusSnapshot, notifyParent: boolean) {
    setStatus(current);
    setMessage(statusMessage(current));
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
    if (verifyKey.current?.otp !== otp) verifyKey.current = { otp, key: crypto.randomUUID() };
    const key = verifyKey.current.key;
    void run(async () => {
      try {
        await verifyOtp(token, attempt.paymentId, otp, key);
      } catch (failure) {
        if (shouldRefreshStatusOnVerifyError(failure)) {
          await refresh(attempt.paymentId, true).catch(() => undefined);
        }
        throw failure;
      }
      verifyKey.current = null;
      setMessage('Payment authorized. Processing settlement with University...');
      await refresh(attempt.paymentId, true);
    });
  }

  useEffect(() => {
    if (!attempt || status?.status !== 'PROCESSING') return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const paymentId = attempt.paymentId;

    const scheduleNext = () => {
      if (!cancelled) {
        timerId = setTimeout(() => void poll(), 1500);
      }
    };

    const poll = async () => {
      try {
        const current = await paymentStatus(token, paymentId);
        if (cancelled) return;
        const previous = lastReportedStatusRef.current;
        setStatus(current);
        setMessage(statusMessage(current));
        if (previous !== current.status) {
          lastReportedStatusRef.current = current.status;
          await onStatusRef.current(current.status);
        }
        if (current.status === 'PROCESSING') {
          scheduleNext();
        }
      } catch (failure) {
        if (cancelled) return;
        if (isUnauthorizedError(failure)) {
          onSessionExpiredRef.current?.();
          return;
        }
        // Transient network glitch during polling; schedule serialized retry.
        scheduleNext();
      }
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== undefined) clearTimeout(timerId);
    };
  }, [attempt, status?.status, token]);

  const awaiting = !status || status.status === 'PENDING_OTP';
  const isSettling = status?.status === 'PROCESSING';

  return (
    <section aria-label="Payment authorization">
      {!attempt ? (
        <form onSubmit={start}>
          <label>
            <input type="checkbox" required /> {PAYMENT_TERMS}
          </label>
          <button disabled={pending}>Email verification code</button>
        </form>
      ) : (
        <>
          {awaiting && (
            <form onSubmit={verify}>
              <label>
                Verification code{' '}
                <input
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  required
                />
              </label>
              <button disabled={pending}>Verify code</button>
            </form>
          )}
          {status && (
            <p>
              Payment status: <strong>{status.status.replaceAll('_', ' ').toLowerCase()}</strong>
              {isSettling && ' ⏳ (settling asynchronously with University...)'}
            </p>
          )}
          {status?.deliveryStatus === 'FAILED' && (
            <p role="alert">
              Verification email could not be delivered. Wait until this attempt expires to start a
              fresh attempt.
            </p>
          )}
          {status?.deliveryStatus === 'UNKNOWN' && (
            <p>Email delivery is unconfirmed. Check your inbox.</p>
          )}
          <button
            disabled={pending}
            onClick={() => void run(() => refresh(attempt.paymentId, true))}
          >
            Refresh payment status
          </button>
          {(status?.status === 'EXPIRED' || status?.status === 'FAILED') && (
            <button
              disabled={pending}
              onClick={() => {
                setAttempt(null);
                setStatus(null);
                setMessage('');
                setError('');
                issueKey.current = null;
                verifyKey.current = null;
                lastReportedStatusRef.current = null;
              }}
            >
              Start a fresh attempt
            </button>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
