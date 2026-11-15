import { studentIdSchema } from '@ibanking/contracts/tuition';
import { z } from 'zod';

export const studentIdParamSchema = studentIdSchema;
export type StudentIdParamDto = z.infer<typeof studentIdParamSchema>;
