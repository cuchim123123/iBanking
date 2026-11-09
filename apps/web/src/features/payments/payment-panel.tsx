import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PAYMENT_TERMS } from '@ibanking/contracts/payment-terms';
import { describeError, initiatePayment, paymentStatus, verifyOtp } from '../../api/banking';

export function PaymentPanel({
  token,
  invoiceId,
  studentId,
  onStatus,
}: {
  token: string;
  invoiceId: string;
  studentId: string;
  onStatus(status: Awaited<ReturnType<typeof paymentStatus>>['status']): Promise<void>;
}) {
  const [attempt, setAttempt] = useState<Awaited<ReturnType<typeof initiatePayment>> | null>(null);
  const [status, setStatus] = useState<Awaited<ReturnType<typeof paymentStatus>> | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const issueKey = useRef<string | null>(null);
  const verifyKey = useRef<{ otp: string; key: string } | null>(null);

  async function run(work: () => Promise<void>) {
    setPending(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = (issueKey.current ??= crypto.randomUUID());
    void run(async () => {
      setAttempt(await initiatePayment(token, invoiceId, studentId, key));
      setMessage('Check your email for the verification code.');
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!attempt) return;
    const otp = String(new FormData(event.currentTarget).get('otp'));
    if (verifyKey.current?.otp !== otp) verifyKey.current = { otp, key: crypto.randomUUID() };
    const key = verifyKey.current.key;
    void run(async () => {
      await verifyOtp(token, attempt.paymentId, otp, key);
      verifyKey.current = null;
      setMessage('Payment authorized. Processing settlement with University...');
      await refresh(attempt.paymentId);
    });
  }

  async function refresh(paymentId: string) {
    const current = await paymentStatus(token, paymentId);
    setStatus(current);
    if (current.status === 'SUCCEEDED') {
      setMessage('Payment completed successfully. Receipt has been queued for email delivery.');
    } else {
      setMessage('');
    }
    await onStatus(current.status);
  }

  useEffect(() => {
    if (!attempt || !status) return;
    const isTransient = status.status === 'PROCESSING';
    if (!isTransient) return;

    let mounted = true;
    const timer = setInterval(async () => {
      try {
        const current = await paymentStatus(token, attempt.paymentId);
        if (!mounted) return;
        setStatus(current);
        if (current.status === 'SUCCEEDED') {
          setMessage('Payment completed successfully. Receipt has been queued for email delivery.');
        } else {
          setMessage('');
        }
        await onStatus(current.status);
      } catch {
        // Transient network glitch during polling; next tick will retry
      }
    }, 1500);

    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [attempt?.paymentId, status?.status, token]);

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
          {status?.deliveryStatus === 'UNKNOWN' && (
            <p>Email delivery is unconfirmed. Check your inbox.</p>
          )}
          <button disabled={pending} onClick={() => void run(() => refresh(attempt.paymentId))}>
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
