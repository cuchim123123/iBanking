import type { UniversityTerminalRecord } from './university-terminal-export.port';

export const PAYMENT_RECOVERY_PORT = Symbol('PAYMENT_RECOVERY_PORT');

export type PaymentRecoveryResult = 'APPLIED' | 'REPLAY' | 'CONFLICT' | 'NOT_TERMINAL' | 'BUSY';

export interface PaymentRecoveryPort {
  recover(
    paymentId: string,
    source: { kind: 'EXPORT'; evidence: UniversityTerminalRecord } | { kind: 'OPERATOR' },
  ): Promise<PaymentRecoveryResult>;
}
