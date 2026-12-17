import type { CaptureReservationResult } from '../capture-reservation/capture-reservation.command';
import type { ReleaseReservationResult } from '../release-reservation/release-reservation.command';
import type { ReserveFundsResult } from '../reserve-funds/reserve-funds.command';

interface AccountSagaIdentity {
  readonly commandId: string;
  readonly paymentId: string;
  readonly accountId: string;
  readonly fingerprint: string;
  readonly legacyFingerprint: string;
}

export type ProcessAccountSagaCommand = AccountSagaIdentity &
  (
    | { readonly operation: 'RESERVE'; readonly amountVnd: string; readonly ttlSeconds: number }
    | { readonly operation: 'CAPTURE'; readonly amountVnd: string }
    | { readonly operation: 'RELEASE'; readonly reason: string; readonly amountVnd?: string }
  );

interface AccountReplyIdentity {
  readonly replyId: string;
  readonly commandId: string;
  readonly paymentId: string;
  readonly recordedAt: string;
}

export type AccountSagaReply = AccountReplyIdentity &
  (
    | ({ readonly operation: 'RESERVE' } & ReserveFundsResult)
    | ({ readonly operation: 'CAPTURE' } & CaptureReservationResult)
    | ({ readonly operation: 'RELEASE' } & ReleaseReservationResult)
  );
