export const RECEIPT_READ_PORT = Symbol('RECEIPT_READ_PORT');

export interface ReceiptReadPort {
  findReceiptTarget(paymentId: string): Promise<{ email: string; amount: string } | null>;
}
