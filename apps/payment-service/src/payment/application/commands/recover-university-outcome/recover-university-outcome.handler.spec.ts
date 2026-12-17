import { describe, expect, it, vi } from 'vitest';
import type { UniversityEvidence } from '../../../domain/university-evidence';
import { RecoverUniversityOutcomeCommand } from './recover-university-outcome.command';
import { RecoverUniversityOutcomeHandler } from './recover-university-outcome.handler';

const closure: UniversityEvidence = {
  bankId: 'test-bank',
  paymentId: 'cc24b54a-e639-44a7-b64b-bbdebb5570cd',
  requestFingerprint: 'a'.repeat(64),
  recordedAt: '2026-12-17T12:00:00.000Z',
  outcome: 'CLOSED',
  code: 'ACCEPTANCE_WINDOW_ELAPSED',
};

describe('RecoverUniversityOutcomeHandler', () => {
  it('rejects a contradictory export despite a matching request fingerprint', async () => {
    const apply = { execute: vi.fn() };
    const handler = new RecoverUniversityOutcomeHandler(
      { inquirePayment: async () => closure },
      apply,
    );
    const command = new RecoverUniversityOutcomeCommand(closure.paymentId, {
      kind: 'EXPORT',
      evidence: { ...closure, outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' },
    });

    await expect(handler.execute(command)).resolves.toBe('CONFLICT');
    expect(apply.execute).not.toHaveBeenCalled();
  });

  it('dispatches only the terminal evidence returned by University inquiry', async () => {
    const apply = { execute: vi.fn().mockResolvedValue('APPLIED') };
    const handler = new RecoverUniversityOutcomeHandler(
      { inquirePayment: async () => closure },
      apply,
    );

    await expect(
      handler.execute(
        new RecoverUniversityOutcomeCommand(closure.paymentId, {
          kind: 'EXPORT',
          evidence: { ...closure },
        }),
      ),
    ).resolves.toBe('APPLIED');
    expect(apply.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: closure.paymentId,
        evidence: closure,
        source: { kind: 'EXPORT_RECOVERY' },
      }),
    );
  });
});
