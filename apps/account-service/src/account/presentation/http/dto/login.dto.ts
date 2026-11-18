import { z } from 'zod';

export const loginSchema = z.strictObject({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
});

export type LoginDto = z.infer<typeof loginSchema>;
