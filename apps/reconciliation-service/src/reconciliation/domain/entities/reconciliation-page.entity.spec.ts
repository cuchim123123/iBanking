import { describe, expect, it } from 'vitest';
import { ReconciliationPage } from './reconciliation-page.entity';

describe('ReconciliationPage Entity', () => {
  it('creates a new page audit entry', () => {
    const page = ReconciliationPage.create({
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
      ReconciliationPage.create({
        actor: '',
        inputCursor: null,
        nextCursor: null,
        matched: 0,
        quarantined: 0,
      }),
    ).toThrow('actor is required');

    expect(() =>
      ReconciliationPage.create({
        actor: 'admin',
        inputCursor: null,
        nextCursor: null,
        matched: -1,
        quarantined: 0,
      }),
    ).toThrow('cannot be negative');
  });
});
