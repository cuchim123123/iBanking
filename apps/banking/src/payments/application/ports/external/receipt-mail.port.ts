export const RECEIPT_MAIL_PORT = Symbol('RECEIPT_MAIL_PORT');

export interface ReceiptMailPort {
  sendReceipt(recipient: string, paymentId: string, amountVnd: string): Promise<void>;
}
