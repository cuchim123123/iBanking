import type { AuthorizationResult } from '../commands/verify-otp/verify-otp.command';
import type { TransactionHandle } from './payment.ports';

export const VERIFY_OPERATION_PORT = Symbol('VERIFY_OPERATION_PORT');

export interface VerifyIdentity {
  readonly payerId: string;
  readonly paymentId: string;
  readonly key: string;
  readonly fingerprint: Buffer;
}

export type VerifyAdmission =
  | { kind: 'ACQUIRED'; token: string; generation: number | null }
  | { kind: 'COMPLETED'; response: AuthorizationResult }
  | { kind: 'CONFLICT' | 'ABSENT' };

export class VerifyClaimLost extends Error {}

export interface VerifyOperationPort {
  // Admission commits before contacting Verification. A finalized payment permits recovery only.
  admit(
    identity: VerifyIdentity,
    generation: number | null,
    allowNew: boolean,
  ): Promise<VerifyAdmission>;
  relinquish(identity: VerifyIdentity, token: string): Promise<void>;
  complete(
    identity: VerifyIdentity,
    token: string,
    response: AuthorizationResult,
    tx: TransactionHandle,
  ): Promise<void>;
}
