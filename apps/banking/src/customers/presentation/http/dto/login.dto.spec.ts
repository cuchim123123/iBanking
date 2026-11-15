import { describe, expect, it } from 'vitest';
import { loginSchema } from './login.dto';

describe('loginSchema', () => {
  it('accepts valid credentials', () => {
    expect(loginSchema.parse({ username: 'demo', password: 'local-tuition-demo' })).toEqual({
      username: 'demo',
      password: 'local-tuition-demo',
    });
  });

  it('rejects empty credentials or unknown properties', () => {
    expect(loginSchema.safeParse({ username: '', password: 'secret' }).success).toBe(false);
    expect(loginSchema.safeParse({ username: 'demo', password: '' }).success).toBe(false);
    expect(
      loginSchema.safeParse({ username: 'demo', password: 'secret', extra: true }).success,
    ).toBe(false);
  });
});
