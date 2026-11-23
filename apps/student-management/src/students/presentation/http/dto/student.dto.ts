import { z } from 'zod';

export const listStudentsQuerySchema = z.strictObject({
  updatedAfter: z.iso.datetime({ offset: true }).optional(),
});

export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;
