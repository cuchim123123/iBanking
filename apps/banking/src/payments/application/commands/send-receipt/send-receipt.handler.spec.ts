import { describe, expect, it } from 'vitest';
import { SendReceiptCommand } from './send-receipt.command';
import { SendReceiptHandler } from './send-receipt.handler';

describe('SendReceiptHandler', () => {
  it('dispatches receipt mail for a succeeded payment', async () => {
    let sent: unknown;
    const handler = new SendReceiptHandler(
      {
        findReceiptTarget: async () => ({ email: 'payer@example.edu.vn', amount: '2500000' }),
      },
      {
        sendReceipt: async (recipient, paymentId, amountVnd) => {
          sent = { recipient, paymentId, amountVnd };
        },
      },
    );

    await expect(
      handler.execute(new SendReceiptCommand('11111111-1111-4111-8111-111111111111')),
    ).resolves.toBe('done');
    expect(sent).toEqual({
      recipient: 'payer@example.edu.vn',
      paymentId: '11111111-1111-4111-8111-111111111111',
      amountVnd: '2500000',
    });
  });

  it('throws when the receipt target does not correspond to a succeeded payment', async () => {
    const handler = new SendReceiptHandler(
      { findReceiptTarget: async () => null },
      { sendReceipt: async () => undefined },
    );

    await expect(
      handler.execute(new SendReceiptCommand('11111111-1111-4111-8111-111111111111')),
    ).rejects.toThrow('Receipt work has no successful payment');
  });
});
