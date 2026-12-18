import { z } from 'zod';
import { studentIdSchema } from '@ibanking/contracts/tuition';

export const listStudentsQuerySchema = z
  .strictObject({
    updatedAfter: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
    afterMssv: studentIdSchema.optional(),
  })
  .refine((query) => !query.afterMssv || query.limit !== undefined);

export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;
