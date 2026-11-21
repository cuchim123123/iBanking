import { describe, expect, it, vi } from 'vitest';
import { Long } from 'mongodb';
import { loadConfig } from '@ibanking/runtime/config';
import {
  bsonLongToBigInt,
  bsonLongToString,
  MongoReadService,
  toBsonLong,
} from './mongo-read.service';

describe('MongoReadService', () => {
  const testJwtSecret = 'test-jwt-secret-key-at-least-32-chars-long';

  it('converts between BigInt and BSON Long without precision loss', () => {
    const rawBig = 1234567890123456789n;
    const bson = toBsonLong(rawBig);
    expect(bson).toBeInstanceOf(Long);
    expect(bsonLongToBigInt(bson)).toBe(rawBig);
    expect(bsonLongToString(bson)).toBe(rawBig.toString());
  });

  it('handles null and undefined safely in BSON utilities', () => {
    expect(bsonLongToBigInt(null)).toBe(0n);
    expect(bsonLongToBigInt(undefined)).toBe(0n);
    expect(bsonLongToString(null)).toBeNull();
    expect(bsonLongToString(undefined)).toBeNull();
  });

  it('fails fast when getDb is called without configured URI', () => {
    const config = loadConfig('history-projection', {
      JWT_SECRET: testJwtSecret,
      MONGO_READ_URI: '',
    });
    const service = new MongoReadService(config);
    expect(service.isConfigured()).toBe(false);
    expect(() => service.getDb()).toThrow('MONGO_READ_URI is not configured');
  });

  it('connects and ensures indexes with mock mongo client', async () => {
    const mockDb = {
      collection: vi.fn(() => ({
        createIndex: vi.fn(async () => 'idx_name'),
      })),
      command: vi.fn(async () => ({ ok: 1 })),
    };
    const mockClient = {
      connect: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      db: vi.fn(() => mockDb),
      startSession: vi.fn(),
    };

    const config = loadConfig('history-projection', {
      JWT_SECRET: testJwtSecret,
      MONGO_READ_URI: 'mongodb://localhost:27017/test',
    });
    const service = new MongoReadService(config, () => mockClient as unknown as never);

    expect(service.isConfigured()).toBe(true);
    await service.onModuleInit();
    expect(mockClient.connect).toHaveBeenCalled();
    expect(mockDb.collection).toHaveBeenCalled();

    await service.ping();
    expect(mockDb.command).toHaveBeenCalledWith({ ping: 1 });

    await service.onApplicationShutdown();
    expect(mockClient.close).toHaveBeenCalled();
  });
});
