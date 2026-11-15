import { studentIdSchema } from '@ibanking/contracts/tuition';
import { z } from 'zod';

export const obligationIdParamSchema = z.uuid();
export const studentIdParamSchema = studentIdSchema;
