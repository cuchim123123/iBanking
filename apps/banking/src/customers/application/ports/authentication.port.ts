export const AUTHENTICATION_PORT = Symbol('AUTHENTICATION_PORT');
export const TOKEN_VERIFIER_PORT = Symbol('TOKEN_VERIFIER_PORT');

export interface AccessToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
}

export interface AuthenticationPort {
  verifyPassword(password: string, hash: string | undefined): Promise<boolean>;
  issueAccessToken(customerId: string): Promise<AccessToken>;
}

export interface TokenVerifierPort {
  verifyAccessToken(token: string): Promise<string>;
}
