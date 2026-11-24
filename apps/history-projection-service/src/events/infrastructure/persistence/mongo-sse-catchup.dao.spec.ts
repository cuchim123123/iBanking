import { describe, expect, it } from 'vitest';
import { Long } from 'mongodb';
import { SSE_EVENT_NAMES } from '@ibanking/contracts';
import { MongoSseCatchupDao } from './mongo-sse-catchup.dao';
import {
  MONGO_COLLECTIONS,
  type MongoReadService,
} from '../../../projection/infrastructure/persistence/mongo-read.service';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';

describe('MongoSseCatchupDao', () => {
  it('maps reserve, capture, release, and customer balance-updated events to complete SSE balance frames', async () => {
    const dao = new MongoSseCatchupDao({
      isConfigured: () => false,
    } as unknown as MongoReadService);

    const reserved = await dao.loadAuthoritativeSnapshotForEvent(PAYER_ID, {
      eventType: 'banking.account.funds-reserved.v1',
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-25T05:00:00.000000Z',
      payload: {
        accountId: ACCOUNT_ID,
        customerId: PAYER_ID,
        paymentId: PAYMENT_ID,
        amountVnd: '1000000',
        resultingPostedVnd: '10000000',
        resultingReservedVnd: '1000000',
        resultingAvailableVnd: '9000000',
        expiresAt: '2026-11-25T05:15:00.000Z',
      },
    });
    expect(reserved).toEqual([
      {
        id: '2',
        event: SSE_EVENT_NAMES.BALANCE_UPDATED,
        data: {
          postedBalanceVnd: '10000000',
          reservedVnd: '1000000',
          availableBalanceVnd: '9000000',
          payerSeq: '2',
          updatedAt: '2026-11-25T05:00:00.000000Z',
        },
      },
    ]);

    const captured = await dao.loadAuthoritativeSnapshotForEvent(PAYER_ID, {
      eventType: 'banking.account.funds-captured.v1',
      payerId: PAYER_ID,
      payerSeq: '3',
      occurredAtUs: '2026-11-25T05:00:05.000000Z',
      payload: {
        accountId: ACCOUNT_ID,
        customerId: PAYER_ID,
        paymentId: PAYMENT_ID,
        amountVnd: '1000000',
        resultingPostedVnd: '9000000',
        resultingReservedVnd: '0',
        resultingAvailableVnd: '9000000',
        capturedAt: '2026-11-25T05:00:05.000Z',
      },
    });
    expect(captured[0]).toMatchObject({
      id: '3',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '9000000',
        reservedVnd: '0',
        availableBalanceVnd: '9000000',
        payerSeq: '3',
      },
    });

    const released = await dao.loadAuthoritativeSnapshotForEvent(PAYER_ID, {
      eventType: 'banking.account.funds-released.v1',
      payerId: PAYER_ID,
      payerSeq: '4',
      occurredAtUs: '2026-11-25T05:00:06.000000Z',
      payload: {
        accountId: ACCOUNT_ID,
        customerId: PAYER_ID,
        paymentId: PAYMENT_ID,
        amountVnd: '1000000',
        reason: 'SAGA_COMPENSATION',
        resultingPostedVnd: '10000000',
        resultingReservedVnd: '0',
        resultingAvailableVnd: '10000000',
        releasedAt: '2026-11-25T05:00:06.000Z',
      },
    });
    expect(released[0]).toMatchObject({
      id: '4',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '10000000',
        reservedVnd: '0',
        availableBalanceVnd: '10000000',
        payerSeq: '4',
      },
    });

    const adjusted = await dao.loadAuthoritativeSnapshotForEvent(PAYER_ID, {
      eventType: 'banking.customer.balance-updated.v1',
      payerId: PAYER_ID,
      payerSeq: '5',
      occurredAtUs: '2026-11-25T05:00:07.000000Z',
      payload: {
        customerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        postedBalanceVnd: '15000000',
        reservedVnd: '1000000',
        availableBalanceVnd: '14000000',
      },
    });
    expect(adjusted[0]).toMatchObject({
      id: '5',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '15000000',
        reservedVnd: '1000000',
        availableBalanceVnd: '14000000',
        payerSeq: '5',
      },
    });
  });

  it('catches up missed balance updates independently using composite cursor on reconnect', async () => {
    const fakeMongo = {
      isConfigured: () => true,
      ensureConnected: async () => undefined,
      collection: (name: string) => {
        if (name === MONGO_COLLECTIONS.PAYER_WATERMARKS) {
          return {
            findOne: async () => ({ _id: PAYER_ID, maxContiguousSeq: Long.fromInt(10) }),
          };
        }
        if (name === MONGO_COLLECTIONS.ACCOUNT_BALANCE_SNAPSHOTS) {
          return {
            findOne: async () => ({
              _id: PAYER_ID,
              customerId: PAYER_ID,
              accountId: ACCOUNT_ID,
              postedBalanceVnd: '10000000',
              reservedVnd: '1000000',
              availableBalanceVnd: '9000000',
              balanceSeq: Long.fromInt(3),
              updatedAtIso: '2026-11-25T05:00:00.000Z',
            }),
          };
        }
        return {
          find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
        };
      },
    } as unknown as MongoReadService;

    const dao = new MongoSseCatchupDao(fakeMongo);

    const catchup = await dao.loadCatchup(PAYER_ID, '10:1', 50);
    expect(catchup.lastSeq).toBe('10:3');
    expect(catchup.events).toHaveLength(1);
    expect(catchup.events[0]).toMatchObject({
      id: '3',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '10000000',
        reservedVnd: '1000000',
        availableBalanceVnd: '9000000',
        payerSeq: '3',
      },
    });

    const alreadyCaughtUp = await dao.loadCatchup(PAYER_ID, '10:3', 50);
    expect(alreadyCaughtUp.lastSeq).toBe('10:3');
    expect(alreadyCaughtUp.events).toHaveLength(0);
  });
});
