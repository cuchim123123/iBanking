import { describe, expect, it } from 'vitest';
import { ReconciliationPageRecord } from './reconciliation-page.record';

describe('ReconciliationPageRecord', () => {
  it('creates a new page audit entry', () => {
    const page = ReconciliationPageRecord.create({
      id: '00000000-0000-4000-8000-000000000001',
      recordedAt: new Date('2026-12-17T00:00:00Z'),
      actor: 'system-worker',
      inputCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      matched: 10,
      quarantined: 1,
    });

    expect(page.id).toBeDefined();
    expect(page.actor).toBe('system-worker');
    expect(page.inputCursor).toBe('cursor-1');
    expect(page.nextCursor).toBe('cursor-2');
    expect(page.matched).toBe(10);
    expect(page.quarantined).toBe(1);
    expect(page.recordedAt).toBeInstanceOf(Date);
  });

  it('rejects empty actor or negative counts', () => {
    expect(() =>
      ReconciliationPageRecord.create({
        id: '00000000-0000-4000-8000-000000000001',
        recordedAt: new Date('2026-12-17T00:00:00Z'),
        actor: '',
        inputCursor: null,
        nextCursor: null,
        matched: 0,
        quarantined: 0,
      }),
    ).toThrow('actor is required');

    expect(() =>
      ReconciliationPageRecord.create({
        id: '00000000-0000-4000-8000-000000000001',
        recordedAt: new Date('2026-12-17T00:00:00Z'),
        actor: 'admin',
        inputCursor: null,
        nextCursor: null,
        matched: -1,
        quarantined: 0,
      }),
    ).toThrow('cannot be negative');
  });
});
