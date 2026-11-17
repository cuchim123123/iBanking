import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { uuidv7 } from './uuid';

describe('uuidv7', () => {
  it('generates RFC 9562 v7 lowercase UUIDs valid under Zod z.uuid()', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(z.uuid().safeParse(id).success).toBe(true);
  });

  it('maintains strict lexicographical monotonicity across tight intra-millisecond bursts', () => {
    const batch = Array.from({ length: 2500 }, () => uuidv7());
    for (let i = 1; i < batch.length; i++) {
      expect(batch[i]! > batch[i - 1]!).toBe(true);
    }
    expect(new Set(batch).size).toBe(batch.length);
  });
});
