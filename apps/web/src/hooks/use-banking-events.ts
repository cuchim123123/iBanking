import { useEffect, useRef, useState } from 'react';
import {
  formatSseCursor,
  parseSseCursor,
  SSE_EVENT_NAMES,
  type SseBalanceUpdatedPayload,
  type SsePaymentUpdatedPayload,
} from '@ibanking/contracts/sse';
import { isUnauthorizedError } from '../api/banking';
import {
  SseHttpError,
  streamBankingEvents,
  type StreamBankingEventsOptions,
} from '../api/banking-events';

export type RealtimeStreamMode = 'connecting' | 'live' | 'fallback';

export interface UseBankingEventsOptions {
  token: string;
  onSessionExpired(message: string): void;
  onBalanceUpdated?(payload: SseBalanceUpdatedPayload): void;
  onPaymentUpdated?(payload: SsePaymentUpdatedPayload): void;
  onReconnected?(): void;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  connectGraceMs?: number;
  streamImpl?: (opts: StreamBankingEventsOptions) => Promise<void>;
}

function parseSeq(raw: string): bigint {
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

export function useBankingEvents({
  token,
  onSessionExpired,
  onBalanceUpdated,
  onPaymentUpdated,
  onReconnected,
  reconnectBaseDelayMs = 500,
  reconnectMaxDelayMs = 5_000,
  connectGraceMs = 1_500,
  streamImpl = streamBankingEvents,
}: UseBankingEventsOptions) {
  const [streamMode, setStreamMode] = useState<RealtimeStreamMode>('connecting');
  const [lastEventId, setLastEventId] = useState<string | null>(null);
  const [balanceUpdate, setBalanceUpdate] = useState<SseBalanceUpdatedPayload | null>(null);
  const [paymentUpdatesById, setPaymentUpdatesById] = useState<
    Record<string, SsePaymentUpdatedPayload>
  >({});

  const lastEventIdRef = useRef<string | null>(null);
  const lastPaymentSeqRef = useRef<bigint | null>(null);
  const lastBalanceSeqRef = useRef<bigint | null>(null);
  const lastPaymentSeqByIdRef = useRef<Map<string, bigint>>(new Map());
  const onSessionExpiredRef = useRef(onSessionExpired);
  const onBalanceUpdatedRef = useRef(onBalanceUpdated);
  const onPaymentUpdatedRef = useRef(onPaymentUpdated);
  const onReconnectedRef = useRef(onReconnected);

  onSessionExpiredRef.current = onSessionExpired;
  onBalanceUpdatedRef.current = onBalanceUpdated;
  onPaymentUpdatedRef.current = onPaymentUpdated;
  onReconnectedRef.current = onReconnected;

  useEffect(() => {
    lastEventIdRef.current = null;
    lastPaymentSeqRef.current = null;
    lastBalanceSeqRef.current = null;
    lastPaymentSeqByIdRef.current = new Map();
    setLastEventId(null);
    setBalanceUpdate(null);
    setPaymentUpdatesById({});
    setStreamMode('connecting');

    let cancelled = false;
    let currentAbort = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let wakeReconnect: (() => void) | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let readyBefore = false;

    const clearTimers = () => {
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        wakeReconnect?.();
      }
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
    };

    const scheduleGraceFallback = () => {
      if (connectGraceMs <= 0) return;
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        if (!cancelled) {
          setStreamMode((prev) => (prev === 'connecting' ? 'fallback' : prev));
        }
      }, connectGraceMs);
    };

    const connectLoop = async () => {
      while (!cancelled) {
        currentAbort = new AbortController();
        let readyOnConnection = false;
        scheduleGraceFallback();

        try {
          await streamImpl({
            token,
            lastEventId: lastEventIdRef.current,
            signal: currentAbort.signal,
            onEvent: (event) => {
              if (cancelled) return;
              clearTimeout(graceTimer);

              if (event.event === SSE_EVENT_NAMES.READY) {
                if (!readyOnConnection && readyBefore) onReconnectedRef.current?.();
                readyOnConnection = true;
                readyBefore = true;
                attempt = 0;
                const cursorRaw = event.data.lastEventId || event.id;
                if (cursorRaw) {
                  const parsed = parseSseCursor(cursorRaw);
                  if (
                    lastPaymentSeqRef.current === null ||
                    parsed.paymentSeq > lastPaymentSeqRef.current
                  ) {
                    lastPaymentSeqRef.current = parsed.paymentSeq;
                  }
                  const nextCursor = formatSseCursor(
                    lastPaymentSeqRef.current,
                    parsed.balanceSeq !== null &&
                      (lastBalanceSeqRef.current === null ||
                        parsed.balanceSeq > lastBalanceSeqRef.current)
                      ? parsed.balanceSeq
                      : lastBalanceSeqRef.current,
                  );
                  lastEventIdRef.current = nextCursor;
                  setLastEventId(nextCursor);
                }
                setStreamMode(event.data.mode === 'kafka' ? 'live' : 'fallback');
                return;
              }

              if (event.event === SSE_EVENT_NAMES.BALANCE_UPDATED) {
                const seq = parseSeq(event.data.payerSeq || event.id);
                const prev = lastBalanceSeqRef.current;
                if (prev !== null && seq <= prev) {
                  return;
                }
                lastBalanceSeqRef.current = seq;
                const nextCursor = formatSseCursor(lastPaymentSeqRef.current ?? 0n, seq);
                lastEventIdRef.current = nextCursor;
                setLastEventId(nextCursor);
                setBalanceUpdate(event.data);
                onBalanceUpdatedRef.current?.(event.data);
                return;
              }

              if (event.event === SSE_EVENT_NAMES.PAYMENT_UPDATED) {
                const seq = parseSeq(event.data.payerSeq || event.id);
                const prev = lastPaymentSeqByIdRef.current.get(event.data.paymentId);
                if (prev !== undefined && seq <= prev) {
                  return;
                }
                lastPaymentSeqByIdRef.current.set(event.data.paymentId, seq);
                if (lastPaymentSeqRef.current === null || seq > lastPaymentSeqRef.current) {
                  lastPaymentSeqRef.current = seq;
                }
                const nextCursor = formatSseCursor(
                  lastPaymentSeqRef.current,
                  lastBalanceSeqRef.current,
                );
                lastEventIdRef.current = nextCursor;
                setLastEventId(nextCursor);
                setPaymentUpdatesById((current) => ({
                  ...current,
                  [event.data.paymentId]: event.data,
                }));
                onPaymentUpdatedRef.current?.(event.data);
              }
            },
          });
        } catch (error) {
          if (cancelled || currentAbort.signal.aborted) {
            return;
          }
          if (
            (error instanceof SseHttpError && error.status === 401) ||
            isUnauthorizedError(error)
          ) {
            clearTimers();
            onSessionExpiredRef.current('Session expired. Please sign in again.');
            return;
          }
        }

        if (cancelled) {
          return;
        }
        clearTimeout(graceTimer);
        setStreamMode('fallback');

        const base = Math.min(
          reconnectMaxDelayMs,
          reconnectBaseDelayMs * 2 ** Math.min(attempt, 4),
        );
        const jitter = reconnectBaseDelayMs > 0 ? Math.floor(Math.random() * 150) : 0;
        const delayMs = base + jitter;
        attempt += 1;

        await new Promise<void>((resolve) => {
          wakeReconnect = () => {
            reconnectTimer = undefined;
            wakeReconnect = undefined;
            resolve();
          };
          reconnectTimer = setTimeout(wakeReconnect, delayMs);
        });
      }
    };

    const handleOnline = () => {
      if (cancelled || reconnectTimer === undefined) return;
      clearTimeout(reconnectTimer);
      wakeReconnect?.();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }

    void connectLoop();

    return () => {
      cancelled = true;
      clearTimers();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
      currentAbort.abort();
    };
  }, [token, reconnectBaseDelayMs, reconnectMaxDelayMs, connectGraceMs, streamImpl]);

  return {
    streamMode,
    lastEventId,
    balanceUpdate,
    paymentUpdatesById,
  };
}
