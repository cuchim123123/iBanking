const TRANSIENT_NETWORK_AND_PG_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08006',
  '08P01',
]);

const TRANSIENT_PRISMA_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

const TRANSIENT_MONGO_ERROR_NAMES = new Set([
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoPoolClearedError',
  'MongoWaitQueueTimeoutError',
  'MongoNotConnectedError',
  'MongoExpiredSessionError',
  'MongoTopologyClosedError',
]);

const TRANSIENT_MONGO_NUMERIC_CODES = new Set([
  91, // ShutdownInProgress
  112, // WriteConflict
  189, // PrimarySteppedDown
  262, // ExceededTimeLimit
  10107, // NotWritablePrimary
  11600, // InterruptedAtShutdown
  11602, // InterruptedDueToReplStateChange
  13435, // NotPrimaryNoSecondaryOk
  13436, // NotPrimaryOrSecondary
]);

const TRANSIENT_MONGO_ERROR_LABELS = new Set([
  'TransientTransactionError',
  'UnknownTransactionCommitResult',
  'ResetPool',
  'RetryableWriteError',
]);

const DEADLOCK_AND_SERIALIZATION_CODES = new Set(['40P01', '40001', 'P2034']);

const TIMEOUT_CODES = new Set(['57014', 'P1008', 'P2024', 'P2028']);

const TRANSIENT_MESSAGE_SNIPPETS = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'Client has encountered a connection error',
  'the database system is starting up',
  'Query read timeout',
  'canceling statement due to statement timeout',
  'Server selection timed out',
  'Topology is closed',
  'Client must be connected',
  'NotWritablePrimary',
  'PrimarySteppedDown',
  'WriteConflict',
] as const;

type ErrorLike = {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  meta?: unknown;
  cause?: unknown;
  errors?: unknown[];
  errorLabels?: unknown;
  errorLabelSet?: unknown;
};

function asErrorLike(error: unknown): ErrorLike | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  return error as ErrorLike;
}

function collectNestedErrors(error: unknown, seen = new Set<unknown>()): ErrorLike[] {
  const candidate = asErrorLike(error);
  if (!candidate || seen.has(error)) {
    return [];
  }
  seen.add(error);
  const items: ErrorLike[] = [candidate];
  if (Array.isArray(candidate.errors)) {
    for (const child of candidate.errors) {
      items.push(...collectNestedErrors(child, seen));
    }
  }
  if (candidate.cause !== undefined) {
    items.push(...collectNestedErrors(candidate.cause, seen));
  }
  return items;
}

function extractCodesFromNode(node: ErrorLike): string[] {
  const codes: string[] = [];
  if (typeof node.code === 'string' && node.code.length > 0) {
    codes.push(node.code);
  }
  if (node.meta && typeof node.meta === 'object' && 'code' in node.meta) {
    const metaCode = (node.meta as { code?: unknown }).code;
    if (typeof metaCode === 'string' && metaCode.length > 0) {
      codes.push(metaCode);
    }
  }
  return codes;
}

/**
 * Extracts the innermost PostgreSQL SQLSTATE or Prisma/Node error code, preferring SQLSTATE from `P2010` meta when present.
 */
export function getDatabaseErrorCode(error: unknown): string | undefined {
  for (const node of collectNestedErrors(error)) {
    if (
      node.code === 'P2010' &&
      node.meta &&
      typeof node.meta === 'object' &&
      'code' in node.meta &&
      typeof (node.meta as { code?: unknown }).code === 'string'
    ) {
      return (node.meta as { code: string }).code;
    }
    if (typeof node.code === 'string' && node.code.length > 0) {
      return node.code;
    }
  }
  return undefined;
}

/** Returns `true` when an error represents a PostgreSQL unique violation (`23505`) or Prisma `P2002`. */
export function isUniqueConstraintError(error: unknown): boolean {
  return collectNestedErrors(error).some((node) => {
    const codes = extractCodesFromNode(node);
    return codes.includes('23505') || codes.includes('P2002');
  });
}

/** Returns `true` when an error represents a PostgreSQL deadlock/serialization failure (`40P01`/`40001`) or Prisma `P2034`. */
export function isDeadlockError(error: unknown): boolean {
  return collectNestedErrors(error).some((node) =>
    extractCodesFromNode(node).some((code) => DEADLOCK_AND_SERIALIZATION_CODES.has(code)),
  );
}

/** Returns `true` when an error is a statement, query, pool, or interactive transaction timeout. */
export function isDatabaseTimeoutError(error: unknown): boolean {
  return collectNestedErrors(error).some((node) => {
    if (extractCodesFromNode(node).some((code) => TIMEOUT_CODES.has(code))) {
      return true;
    }
    if (typeof node.message === 'string') {
      return (
        node.message.includes('Query read timeout') ||
        node.message.includes('canceling statement due to statement timeout') ||
        node.message.includes('timeout exceeded when trying to connect')
      );
    }
    return false;
  });
}

/**
 * Returns `true` when either `pg` or Prisma failed due to transient connectivity, crash recovery, pool/statement timeout, or deadlock.
 */
export function isTransientDatabaseError(error: unknown): boolean {
  if (isDeadlockError(error) || isDatabaseTimeoutError(error)) {
    return true;
  }
  return collectNestedErrors(error).some((node) => {
    if (
      typeof node.name === 'string' &&
      (node.name === 'PrismaClientInitializationError' ||
        node.name === 'PrismaClientRustPanicError' ||
        TRANSIENT_MONGO_ERROR_NAMES.has(node.name))
    ) {
      return true;
    }
    if (typeof node.code === 'number' && TRANSIENT_MONGO_NUMERIC_CODES.has(node.code)) {
      return true;
    }
    if (
      Array.isArray(node.errorLabels) &&
      node.errorLabels.some(
        (label) => typeof label === 'string' && TRANSIENT_MONGO_ERROR_LABELS.has(label),
      )
    ) {
      return true;
    }
    if (
      node.errorLabelSet instanceof Set &&
      [...node.errorLabelSet].some(
        (label) => typeof label === 'string' && TRANSIENT_MONGO_ERROR_LABELS.has(label),
      )
    ) {
      return true;
    }
    if (
      extractCodesFromNode(node).some(
        (code) => TRANSIENT_NETWORK_AND_PG_CODES.has(code) || TRANSIENT_PRISMA_CODES.has(code),
      )
    ) {
      return true;
    }
    const message = node.message;
    if (typeof message === 'string') {
      return TRANSIENT_MESSAGE_SNIPPETS.some((snippet) => message.includes(snippet));
    }
    return false;
  });
}

export interface DeadlockRetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
}

/**
 * Executes a side-effect-free database transaction callback with bounded jittered retries
 * strictly on PostgreSQL deadlock / serialization errors (`40P01`, `40001`, Prisma `P2034`).
 */
export async function runWithDeadlockRetry<T>(
  work: () => Promise<T>,
  options: DeadlockRetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? 15);

  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= maxAttempts || !isDeadlockError(error)) {
        throw error;
      }
      const jitterMs = Math.floor(Math.random() * baseDelayMs);
      const delayMs = baseDelayMs * attempt + jitterMs;
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
