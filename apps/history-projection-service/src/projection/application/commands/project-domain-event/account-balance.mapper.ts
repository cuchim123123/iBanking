export interface ExtractedAccountBalanceSnapshot {
  readonly customerId: string;
  readonly accountId: string;
  readonly postedBalanceVnd: string;
  readonly reservedVnd: string;
  readonly availableBalanceVnd: string;
  readonly balanceSeq: string;
  readonly updatedAtIso: string;
}

const ACCOUNT_BALANCE_EVENT_TYPES = new Set([
  'banking.account.funds-reserved.v1',
  'banking.account.funds-captured.v1',
  'banking.account.funds-released.v1',
  'banking.customer.balance-updated.v1',
]);

function readNumericString(value: unknown): string | null {
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) {
    return value;
  }
  return null;
}

/**
 * Extracts a complete (posted, reserved, available) balance triple from an Account or Balance
 * domain event without ever fabricating '0' for missing fields.
 */
export function extractAccountBalanceSnapshot(
  rawEvent: Record<string, unknown>,
  options: { includeCustomerCreated?: boolean } = {},
): ExtractedAccountBalanceSnapshot | null {
  const eventType = String(rawEvent.eventType ?? '');
  const isBalanceEvent = ACCOUNT_BALANCE_EVENT_TYPES.has(eventType);
  const isCreatedEvent =
    options.includeCustomerCreated === true && eventType === 'banking.customer.created.v1';

  if (!isBalanceEvent && !isCreatedEvent) {
    return null;
  }

  const payload = (rawEvent.payload ?? {}) as Record<string, unknown>;
  const customerId = String(payload.customerId ?? rawEvent.payerId ?? '');
  const accountId = String(payload.accountId ?? rawEvent.aggregateId ?? '');
  const balanceSeq = readNumericString(rawEvent.payerSeq) ?? '0';
  const updatedAtIso = String(
    payload.capturedAt ??
      payload.releasedAt ??
      payload.updatedAt ??
      rawEvent.occurredAtUs ??
      new Date().toISOString(),
  );

  if (!customerId || !accountId) {
    return null;
  }

  if (isCreatedEvent) {
    const posted = readNumericString(payload.postedBalanceVnd);
    if (!posted) {
      return null;
    }
    return {
      customerId,
      accountId,
      postedBalanceVnd: posted,
      reservedVnd: '0',
      availableBalanceVnd: posted,
      balanceSeq,
      updatedAtIso,
    };
  }

  let posted = readNumericString(payload.postedBalanceVnd ?? payload.resultingPostedVnd);
  let reserved = readNumericString(payload.reservedVnd ?? payload.resultingReservedVnd);
  let available = readNumericString(payload.availableBalanceVnd ?? payload.resultingAvailableVnd);

  if (posted !== null && reserved !== null && available === null) {
    const derived = BigInt(posted) - BigInt(reserved);
    available = (derived >= 0n ? derived : 0n).toString();
  } else if (posted !== null && available !== null && reserved === null) {
    const derived = BigInt(posted) - BigInt(available);
    reserved = (derived >= 0n ? derived : 0n).toString();
  } else if (posted === null && reserved !== null && available !== null) {
    posted = (BigInt(available) + BigInt(reserved)).toString();
  }

  if (posted === null || reserved === null || available === null) {
    return null;
  }

  return {
    customerId,
    accountId,
    postedBalanceVnd: posted,
    reservedVnd: reserved,
    availableBalanceVnd: available,
    balanceSeq,
    updatedAtIso,
  };
}
