import type { PoolClient } from 'pg';
import type {
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';
import type {
  SagaReplyTransaction,
  SagaReplyUnitOfWork,
} from '../../application/ports/saga-reply.unit-of-work.port';
import type { ParticipantReply } from '../../domain/participant-evidence';

const consumer = 'payment-saga-reply-consumer';

export class PostgresSagaReplyUnitOfWork implements SagaReplyUnitOfWork {
  constructor(
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly payments: PaymentRepositoryPort,
    private readonly sagas: Required<
      Pick<PaymentSagaRepositoryPort, 'findByIdForUpdate' | 'update'>
    >,
    private readonly guards: ObligationGuardRepositoryPort,
    private readonly outbox: PaymentOutboxPort,
  ) {}

  transaction<T>(work: (tx: SagaReplyTransaction) => Promise<T>): Promise<T> {
    return this.uow.transaction((handle) => {
      const db = handle as PoolClient;
      return work({
        now: async () =>
          (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now,
        lockPayment: (id) => this.payments.findByIdForUpdate(id, db),
        lockSaga: (id) => this.sagas.findByIdForUpdate(id, db),
        receive: (reply, digest) => this.receive(db, reply, digest),
        quarantine: async (reply, digest, reason) => {
          await db.query(
            `INSERT INTO settlement_quarantine (digest,payment_id,source,reason,event_id,evidence)
             VALUES ($1,$2,'PARTICIPANT_REPLY',$3,$4,$5) ON CONFLICT (digest) DO NOTHING`,
            [digest, reply.paymentId, reason, reply.replyId, JSON.stringify(reply)],
          );
        },
        savePayment: (payment) => this.payments.update(payment, db),
        saveSaga: (saga) => this.sagas.update(saga, db),
        releaseGuard: (id) => this.guards.release(id, db),
        append: (event) => this.outbox.append(event, db),
      });
    });
  }

  private async receive(
    db: PoolClient,
    reply: ParticipantReply,
    digest: string,
  ): Promise<'NEW' | 'REPLAY' | 'CONFLICT'> {
    const params = [consumer, reply.replyId, Buffer.from(digest, 'hex')];
    const inserted = await db.query(
      `INSERT INTO consumer_inbox (consumer_name,event_id,event_type,payload_hash,processed_at)
       VALUES ($1,$2,$4,$3,clock_timestamp()) ON CONFLICT (consumer_name,event_id) DO NOTHING`,
      [...params, reply.step],
    );
    if (inserted.rowCount === 1) return 'NEW';
    const {
      rows: [entry],
    } = await db.query<{ matches: boolean }>(
      `SELECT payload_hash = $3 AS matches FROM consumer_inbox WHERE consumer_name=$1 AND event_id=$2`,
      params,
    );
    return entry?.matches ? 'REPLAY' : 'CONFLICT';
  }
}
