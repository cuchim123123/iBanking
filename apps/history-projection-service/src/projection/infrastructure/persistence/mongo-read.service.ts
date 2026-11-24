import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { EnrollmentStatus, TuitionCaseStatus } from '@ibanking/contracts';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime';
import {
  Long,
  MongoClient,
  ReadConcern,
  ReadPreference,
  WriteConcern,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type TransactionOptions,
} from 'mongodb';

export const MONGO_COLLECTIONS = {
  PAYMENT_HISTORY_CASES: 'payment_history_cases',
  STUDENT_SNAPSHOTS: 'student_snapshots',
  TUITION_SNAPSHOTS: 'tuition_snapshots',
  CUSTOMER_SNAPSHOTS: 'customer_snapshots',
  ACCOUNT_BALANCE_SNAPSHOTS: 'account_balance_snapshots',
  PAYER_WATERMARKS: 'payer_projection_watermarks',
  PROCESSED_EVENTS: 'processed_events',
} as const;

export type PaymentCaseStatus =
  'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export type ReceiptDeliveryState =
  'NOT_QUEUED' | 'QUEUED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';

export interface StudentSnapshotDocument {
  _id: string;
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
  studentVersion: Long;
  updatedAt: Date;
}

export interface TuitionSnapshotDocument {
  _id: string;
  obligationId: string;
  mssv: string | null;
  academicTerm: string | null;
  amountVnd: Long | null;
  amountVndText: string | null;
  version: string | null;
  obligationStatus: 'OPEN' | 'PAID' | null;
  caseStatus: TuitionCaseStatus | null;
  settlementId: string | null;
  paymentId: string | null;
  rejectionCode: string | null;
  tuitionVersion: Long;
  updatedAt: Date;
}

export interface CustomerSnapshotDocument {
  _id: string;
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  lastVersion: number;
  updatedAt: Date;
}

export interface PaymentCaseTimelineEntry {
  eventId: string;
  stepType: string;
  title: string;
  detail: string;
  occurredAtIso: string;
  aggregateVersion: number;
}

export interface PaymentHistoryCaseDocument {
  _id: string;
  paymentId: string;
  payerId: string;
  obligationId: string;
  mssv: string | null;
  amountVnd: Long | null;
  amountVndText: string | null;
  status: PaymentCaseStatus;
  failureCode: string | null;
  releasedHold?: boolean;
  otpDeliveryStatus: string;
  receiptDeliveryStatus: ReceiptDeliveryState;
  otpExpiresAt: Date | null;
  createdAt: Date | null;
  createdAtIso: string | null;
  sortAtIso: string;
  completedAt: Date | null;
  completedAtIso?: string | null;
  postedAt: Date | null;
  postedAtIso: string | null;
  journalId: string | null;
  payer: {
    customerId: string;
    fullName: string | null;
    email: string | null;
  };
  student: {
    mssv: string | null;
    beneficiaryNameAtPayment: string | null;
    currentFullName: string | null;
    faculty: string | null;
    enrollmentStatus: EnrollmentStatus | null;
    studentVersion: Long | null;
  };
  tuition: {
    obligationId: string;
    academicTerm: string | null;
    obligationVersion: string | null;
    status: TuitionCaseStatus | null;
    settlementId: string | null;
    rejectionCode: string | null;
    tuitionVersion: Long | null;
  };
  receipt: {
    deliveryStatus: ReceiptDeliveryState;
    recipientEmail: string | null;
    lastError: string | null;
  };
  timeline: PaymentCaseTimelineEntry[];
  _sources: {
    lastPaymentVersion: number;
    lastOtpVersion: number;
    lastReceiptVersion: number;
    tuitionVersion: Long;
    studentVersion: Long;
    projectionGeneration: number;
  };
}

export interface PayerProjectionWatermarkDocument {
  _id: string;
  payerId: string;
  maxContiguousSeq: Long;
  bufferedSeqs: Long[];
  generation: number;
  updatedAt: Date;
}

export interface AccountBalanceSnapshotDocument {
  _id: string;
  customerId: string;
  accountId: string;
  postedBalanceVnd: string;
  reservedVnd: string;
  availableBalanceVnd: string;
  balanceSeq: Long;
  updatedAtIso: string;
  updatedAt: Date;
}

export interface ProcessedEventDocument {
  _id: string;
  eventType: string;
  processedAt: Date;
}

export const MONGO_CLIENT_FACTORY = Symbol('MONGO_CLIENT_FACTORY');

export interface MongoClientLike {
  connect(): Promise<unknown>;
  close(): Promise<void>;
  db(dbName?: string): Db;
  startSession(): ClientSession;
}

export function toBsonLong(value: string | number | bigint): Long {
  if (typeof value === 'bigint') {
    return Long.fromString(value.toString(), 10);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`Unsafe integer converted to BSON Long: ${value}`);
    }
    return Long.fromString(String(value), 10);
  }
  return Long.fromString(value, 10);
}

function isSerializedLong(
  value: unknown,
): value is { low: number; high: number; unsigned?: boolean } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Long) &&
    'low' in value &&
    'high' in value &&
    typeof value.low === 'number' &&
    typeof value.high === 'number'
  );
}

export function bsonLongToBigInt(
  value: Long | bigint | number | string | null | undefined,
): bigint {
  if (value == null) return 0n;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (isSerializedLong(value)) {
    return BigInt(Long.fromBits(value.low, value.high, Boolean(value.unsigned)).toString());
  }
  return BigInt(value.toString());
}

export function bsonLongToString(
  value: Long | bigint | number | string | null | undefined,
): string | null {
  if (value == null) return null;
  if (isSerializedLong(value)) {
    return Long.fromBits(value.low, value.high, Boolean(value.unsigned)).toString();
  }
  return value.toString();
}

const TX_OPTIONS: TransactionOptions = {
  readPreference: ReadPreference.primary,
  readConcern: new ReadConcern('majority'),
  writeConcern: new WriteConcern('majority', undefined, true),
};

@Injectable()
export class MongoReadService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MongoReadService.name);
  private readonly client: MongoClientLike | null;
  private readonly dbName: string;
  private connectPromise: Promise<void> | null = null;
  private indexesReady = false;

  constructor(
    @Inject(SERVICE_CONFIG) config: HistoryProjectionConfig,
    @Optional() @Inject(MONGO_CLIENT_FACTORY) clientFactory?: (uri: string) => MongoClientLike,
  ) {
    this.dbName = config.MONGO_READ_DB_NAME;
    this.client = config.MONGO_READ_URI
      ? clientFactory
        ? clientFactory(config.MONGO_READ_URI)
        : new MongoClient(config.MONGO_READ_URI, {
            serverSelectionTimeoutMS: 2_000,
            connectTimeoutMS: 2_000,
            socketTimeoutMS: 5_000,
            maxPoolSize: 20,
          })
      : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      return;
    }
    try {
      await this.ensureIndexes();
    } catch (error) {
      this.logger.warn({
        event: 'mongo_read_init_deferred',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.indexesReady = false;
    this.connectPromise = null;
    if (this.client) {
      await this.client.close().catch(() => undefined);
    }
  }

  getDb(): Db {
    if (!this.client) {
      throw new Error('MONGO_READ_URI is not configured');
    }
    return this.client.db(this.dbName);
  }

  collection<T extends Document>(name: string): Collection<T> {
    return this.getDb().collection<T>(name);
  }

  async ensureConnected(): Promise<void> {
    if (!this.client) {
      throw new Error('MONGO_READ_URI is not configured');
    }
    if (!this.connectPromise) {
      this.connectPromise = this.client
        .connect()
        .then(() => undefined)
        .catch((error) => {
          this.connectPromise = null;
          throw error;
        });
    }
    await this.connectPromise;
  }

  async ensureIndexes(): Promise<void> {
    await this.ensureConnected();
    if (this.indexesReady) {
      return;
    }

    const db = this.getDb();
    const cases = db.collection<PaymentHistoryCaseDocument>(
      MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
    );
    await Promise.all([
      cases.createIndex({ payerId: 1, sortAtIso: -1, _id: -1 }, { name: 'idx_payer_posted' }),
      cases.createIndex(
        { payerId: 1, mssv: 1, sortAtIso: -1, _id: -1 },
        { name: 'idx_payer_mssv_posted' },
      ),
      cases.createIndex(
        { payerId: 1, status: 1, sortAtIso: -1, _id: -1 },
        { name: 'idx_payer_status_posted' },
      ),
      cases.createIndex(
        { payerId: 1, status: 1, mssv: 1, sortAtIso: -1, _id: -1 },
        { name: 'idx_payer_status_mssv_posted' },
      ),
      cases.createIndex({ obligationId: 1 }, { name: 'idx_obligation' }),
      cases.createIndex({ mssv: 1, status: 1 }, { name: 'idx_mssv_status' }),
      cases.createIndex({ 'student.mssv': 1 }, { name: 'idx_student_mssv' }),
      db
        .collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS)
        .createIndex({ updatedAt: -1 }, { name: 'idx_student_updated' }),
      db
        .collection<TuitionSnapshotDocument>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS)
        .createIndex({ mssv: 1, updatedAt: -1 }, { name: 'idx_tuition_mssv_updated' }),
      db
        .collection<CustomerSnapshotDocument>(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS)
        .createIndex({ updatedAt: -1 }, { name: 'idx_customer_updated' }),
      db
        .collection<AccountBalanceSnapshotDocument>(MONGO_COLLECTIONS.ACCOUNT_BALANCE_SNAPSHOTS)
        .createIndex({ updatedAt: -1 }, { name: 'idx_balance_snapshot_updated' }),
      db
        .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
        .createIndex({ updatedAt: -1 }, { name: 'idx_watermark_updated' }),
      db
        .collection<ProcessedEventDocument>(MONGO_COLLECTIONS.PROCESSED_EVENTS)
        .createIndex({ processedAt: -1 }, { name: 'idx_processed_at' }),
    ]);

    this.indexesReady = true;
  }

  async ping(): Promise<void> {
    await this.ensureConnected();
    await this.getDb().command({ ping: 1 });
  }

  async withTransaction<T>(work: (session: ClientSession, db: Db) => Promise<T>): Promise<T> {
    await this.ensureIndexes();
    if (!this.client) {
      throw new Error('MONGO_READ_URI is not configured');
    }

    const session = this.client.startSession();
    try {
      return await session.withTransaction(async () => work(session, this.getDb()), TX_OPTIONS);
    } finally {
      await session.endSession();
    }
  }
}
