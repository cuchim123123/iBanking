import {
  SSE_EVENT_NAMES,
  sseBalanceUpdatedPayloadSchema,
  ssePaymentUpdatedPayloadSchema,
  sseReadyPayloadSchema,
  type SseServerEvent,
} from '@ibanking/contracts/sse';

export class SseHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SseHttpError';
  }
}

export interface StreamBankingEventsOptions {
  token: string;
  lastEventId?: string | null;
  signal: AbortSignal;
  onEvent(event: SseServerEvent): void;
  fetchImpl?: typeof fetch;
}

interface SseFrameAccumulator {
  id: string | null;
  event: string;
  dataLines: string[];
}

function resetFrame(): SseFrameAccumulator {
  return { id: null, event: 'message', dataLines: [] };
}

function parseSseEventFrame(frame: SseFrameAccumulator): SseServerEvent | null {
  if (frame.dataLines.length === 0) {
    return null;
  }
  const rawData = frame.dataLines.join('\n');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawData);
  } catch {
    return null;
  }

  const eventId = frame.id ?? '0';
  switch (frame.event) {
    case SSE_EVENT_NAMES.READY: {
      const parsed = sseReadyPayloadSchema.safeParse(parsedJson);
      return parsed.success
        ? { id: eventId, event: SSE_EVENT_NAMES.READY, data: parsed.data }
        : null;
    }
    case SSE_EVENT_NAMES.PAYMENT_UPDATED: {
      const parsed = ssePaymentUpdatedPayloadSchema.safeParse(parsedJson);
      return parsed.success
        ? { id: eventId, event: SSE_EVENT_NAMES.PAYMENT_UPDATED, data: parsed.data }
        : null;
    }
    case SSE_EVENT_NAMES.BALANCE_UPDATED: {
      const parsed = sseBalanceUpdatedPayloadSchema.safeParse(parsedJson);
      return parsed.success
        ? { id: eventId, event: SSE_EVENT_NAMES.BALANCE_UPDATED, data: parsed.data }
        : null;
    }
    default:
      return null;
  }
}

export function createSseStreamParser(onEvent: (event: SseServerEvent) => void) {
  let buffer = '';
  let current = resetFrame();

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      const parsed = parseSseEventFrame(current);
      current = resetFrame();
      if (parsed) {
        onEvent(parsed);
      }
      return;
    }

    if (line.startsWith(':')) {
      return;
    }

    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    const rawValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;

    if (field === 'id' && !value.includes('\0')) {
      current.id = value;
    } else if (field === 'event') {
      current.event = value;
    } else if (field === 'data') {
      current.dataLines.push(value);
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let start = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        if (buffer[i] === '\n') {
          processLine(buffer.slice(start, i));
          start = i + 1;
        }
      }
      buffer = buffer.slice(start);
    },
    finish() {
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = '';
      }
      processLine('');
    },
  };
}

async function readErrorDetails(response: Response): Promise<{ code: string; message: string }> {
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string };
      message?: string;
    };
    const code = body.error?.code ?? `HTTP_${response.status}`;
    const message = body.error?.message ?? body.message ?? `HTTP ${response.status}`;
    return { code, message };
  } catch {
    return { code: `HTTP_${response.status}`, message: `HTTP ${response.status}` };
  }
}

export async function streamBankingEvents({
  token,
  lastEventId,
  signal,
  onEvent,
  fetchImpl = fetch,
}: StreamBankingEventsOptions): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    Authorization: `Bearer ${token}`,
  };
  if (lastEventId) {
    headers['Last-Event-ID'] = lastEventId;
  }

  const response = await fetchImpl('/api/v1/events/stream', {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal,
  });

  if (!response.ok) {
    const details = await readErrorDetails(response);
    throw new SseHttpError(response.status, details.code, details.message);
  }

  if (!response.body) {
    throw new Error('SSE response stream is unavailable');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseStreamParser(onEvent);
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancelOnAbort, { once: true });

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }
    const tail = decoder.decode();
    if (tail) {
      parser.push(tail);
    }
    if (!signal.aborted) {
      parser.finish();
    }
  } finally {
    signal.removeEventListener('abort', cancelOnAbort);
    reader.releaseLock();
  }
}
