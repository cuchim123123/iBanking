import { apiError } from '../../../../../../packages/runtime/http-errors';
import { bearerToken } from '../../../../../../packages/contracts/tuition';
import type { Authentication } from '../../infrastructure/authentication';

export async function authenticatedPayer(auth: Authentication, header: string | undefined): Promise<string> {
  const token = bearerToken(header);
  if (token) {
    try {
      return await auth.verifyAccessToken(token);
    } catch {
      throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }
  throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
}
