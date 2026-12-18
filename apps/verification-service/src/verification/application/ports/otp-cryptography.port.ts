export interface OtpCryptographyPort {
  allocate(paymentId: string): {
    readonly challengeId: string;
    readonly fingerprintHex: string;
    readonly encryptedOtpBase64: string;
  };
  fingerprint(code: string): Buffer;
  fingerprintsMatch(a: Buffer, b: Buffer): boolean;
  open(paymentId: string, encrypted: Buffer): string;
}
