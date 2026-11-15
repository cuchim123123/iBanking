import type { TerminalResult } from '@ibanking/contracts/settlement';

export const CALLBACK_SOURCE_PORT = Symbol('CALLBACK_SOURCE_PORT');

export interface CallbackSourcePort {
  loadPendingCallback(
    paymentId: string,
  ): Promise<{ eventId: string; result: TerminalResult } | null>;
}
