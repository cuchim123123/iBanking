import type { Pool, PoolClient } from 'pg';
import {
  PaymentSaga,
  StaleWorkerError,
  type SagaStatus,
  type SagaStepName,
  type SagaStepRecord,
} from '../../domain';
import type {
  PaymentSagaRepositoryPort,
  SagaClaimFilter,
} from '../../application/ports/payment.ports';

interface SagaRow {
  id: string;
  current_step: SagaStepName;
  status: SagaStatus;
  claim_token: string | null;
  lease_until: Date | null;
  attempts: number;
  next_attempt_at: Date;
  payload: Record<string, unknown>;
  version: number;
  active_command_id?: string | null;
  command_dispatched_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface StepJsonRow {
  step_name: SagaStepName;
  status: 'PENDING' | 'EXECUTED' | 'COMPENSATED' | 'FAILED';
  result: unknown;
  executed_at: string | Date;
}

interface ClaimedSagaRow extends SagaRow {
  steps: StepJsonRow[] | null;
}

export class PostgresPaymentSagaRepository implements PaymentSagaRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private mapSteps(rows: readonly StepJsonRow[] | null | undefined): SagaStepRecord[] {
    if (!rows || rows.length === 0) return [];
    return rows.map((row) => ({
      stepName: row.step_name,
      status: row.status,
      result: row.result,
      executedAt: row.executed_at instanceof Date ? row.executed_at : new Date(row.executed_at),
    }));
  }

  private mapRow(row: SagaRow, steps: SagaStepRecord[]): PaymentSaga {
    return PaymentSaga.reconstitute({
      id: row.id,
      currentStep: row.current_step,
      status: row.status,
      claimToken: row.claim_token,
      leaseUntil: row.lease_until,
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
      payload: row.payload ?? {},
      version: row.version ?? 1,
      activeCommandId: row.active_command_id ?? null,
      commandDispatchedAt: row.command_dispatched_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      stepHistory: steps,
    });
  }

  async findById(id: string, client?: PoolClient): Promise<PaymentSaga | null> {
    const db = client ?? this.pool;
    const res = await db.query<ClaimedSagaRow>(
      `SELECT s.id, s.current_step, s.status, s.claim_token, s.lease_until,
              s.attempts, s.next_attempt_at, s.payload, s.version,
              s.active_command_id, s.command_dispatched_at, s.created_at, s.updated_at,
              COALESCE(
                (
                  SELECT json_agg(
                    json_build_object(
                      'step_name', st.step_name,
                      'status', st.status,
                      'result', st.result,
                      'executed_at', st.executed_at
                    ) ORDER BY st.executed_at ASC
                  )
                  FROM payment_saga_steps st
                  WHERE st.saga_id = s.id
                ),
                '[]'::json
              ) AS steps
       FROM payment_sagas s
       WHERE s.id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    return this.mapRow(row, this.mapSteps(row.steps));
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<PaymentSaga | null> {
    const res = await client.query<ClaimedSagaRow>(
      `SELECT s.id, s.current_step, s.status, s.claim_token, s.lease_until,
              s.attempts, s.next_attempt_at, s.payload, s.version,
              s.active_command_id, s.command_dispatched_at, s.created_at, s.updated_at,
              COALESCE(
                (
                  SELECT json_agg(
                    json_build_object(
                      'step_name', st.step_name,
                      'status', st.status,
                      'result', st.result,
                      'executed_at', st.executed_at
                    ) ORDER BY st.executed_at ASC
                  )
                  FROM payment_saga_steps st
                  WHERE st.saga_id = s.id
                ),
                '[]'::json
              ) AS steps
       FROM payment_sagas s
       WHERE s.id = $1
       FOR UPDATE OF s`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    return this.mapRow(row, this.mapSteps(row.steps));
  }

  async save(saga: PaymentSaga, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO payment_sagas (
         id, current_step, status, claim_token, lease_until,
         attempts, next_attempt_at, payload, version,
         active_command_id, command_dispatched_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        saga.id,
        saga.currentStep,
        saga.status,
        saga.claimToken,
        saga.leaseUntil,
        saga.attempts,
        saga.nextAttemptAt,
        JSON.stringify(saga.payload),
        saga.version,
        saga.activeCommandId,
        saga.commandDispatchedAt,
        saga.createdAt,
        saga.updatedAt,
      ],
    );

    await this.persistSteps(saga, client);
  }

  async now(client?: PoolClient): Promise<Date> {
    return (await (client ?? this.pool).query<{ now: Date }>('SELECT clock_timestamp() AS now'))
      .rows[0]!.now;
  }

  updateClaimed(saga: PaymentSaga, client: PoolClient): Promise<void> {
    return this.persist(saga, client, true);
  }

  update(saga: PaymentSaga, client: PoolClient): Promise<void> {
    return this.persist(saga, client, false);
  }

  private async persist(saga: PaymentSaga, client: PoolClient, worker: boolean): Promise<void> {
    const res = await client.query(
      `UPDATE payment_sagas
       SET current_step = $2, status = $3, claim_token = $4,
           lease_until = $5, attempts = $6, next_attempt_at = $7,
           payload = $8, version = version + 1, updated_at = $9,
           active_command_id = $12, command_dispatched_at = $13
       WHERE id = $1
         AND claim_token IS NOT DISTINCT FROM $10
         AND version = $11
         AND (NOT $14::boolean OR (claim_token IS NOT NULL AND lease_until > clock_timestamp()))`,
      [
        saga.id,
        saga.currentStep,
        saga.status,
        saga.claimToken,
        saga.leaseUntil,
        saga.attempts,
        saga.nextAttemptAt,
        JSON.stringify(saga.payload),
        saga.updatedAt,
        saga.heldClaimToken,
        saga.version,
        saga.activeCommandId,
        saga.commandDispatchedAt,
        worker,
      ],
    );

    if (res.rowCount === 0) {
      throw new StaleWorkerError(saga.id);
    }

    await this.persistSteps(saga, client);
    saga.commitVersion();
  }

  private async persistSteps(saga: PaymentSaga, client: PoolClient): Promise<void> {
    if (saga.stepHistory.length === 0) return;

    // Deduplicate by step_name keeping the latest record so UNNEST ON CONFLICT DO UPDATE
    // never affects the same (saga_id, step_name) row twice in a single statement.
    const latestByStep = new Map<string, SagaStepRecord>();
    for (const step of saga.stepHistory) {
      latestByStep.set(step.stepName, step);
    }

    const deduped = Array.from(latestByStep.values());
    const stepNames = deduped.map((step) => step.stepName);
    const statuses = deduped.map((step) => step.status);
    const results = deduped.map((step) => (step.result ? JSON.stringify(step.result) : null));
    const executedAts = deduped.map((step) => step.executedAt);

    await client.query(
      `INSERT INTO payment_saga_steps (saga_id, step_name, status, result, executed_at)
       SELECT $1::uuid, u.step_name, u.status, u.result, u.executed_at
       FROM unnest($2::text[], $3::text[], $4::jsonb[], $5::timestamptz[])
         AS u(step_name, status, result, executed_at)
       ON CONFLICT (saga_id, step_name)
       DO UPDATE SET status = EXCLUDED.status,
                     result = EXCLUDED.result,
                     executed_at = EXCLUDED.executed_at`,
      [saga.id, stepNames, statuses, results, executedAts],
    );
  }

  async claimNextRunnable(
    claimToken: string,
    leaseDurationMs: number,
    client?: PoolClient,
  ): Promise<PaymentSaga | null> {
    const claimed = await this.claimNextRunnableBatch(
      claimToken,
      leaseDurationMs,
      1,
      'all',
      client,
    );
    return claimed[0] ?? null;
  }

  async claimNextRunnableBatch(
    claimToken: string,
    leaseDurationMs: number,
    limit: number,
    filter: SagaClaimFilter = 'all',
    client?: PoolClient,
  ): Promise<PaymentSaga[]> {
    const boundedLimit = Math.max(1, Math.min(64, Math.floor(limit)));
    const db = client ?? this.pool;
    const res = await db.query<ClaimedSagaRow>(
      `WITH candidate AS (
         SELECT id
         FROM payment_sagas
         WHERE status IN ('RUNNING', 'COMPENSATING')
           AND next_attempt_at <= clock_timestamp()
           AND (lease_until IS NULL OR lease_until < clock_timestamp())
           AND (
             $4::text = 'all'
             OR ($4::text = 'university' AND current_step IN ('DISPATCH_UNIVERSITY', 'AWAIT_UNIVERSITY'))
             OR ($4::text = 'general' AND current_step NOT IN ('DISPATCH_UNIVERSITY', 'AWAIT_UNIVERSITY'))
           )
         ORDER BY next_attempt_at ASC, id ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       ),
       updated AS (
         UPDATE payment_sagas s
         SET claim_token = $1,
             lease_until = clock_timestamp() + ($2 || ' milliseconds')::interval,
             attempts = attempts + 1,
             version = version + 1,
             updated_at = clock_timestamp()
         FROM candidate
         WHERE s.id = candidate.id
         RETURNING s.id, s.current_step, s.status, s.claim_token, s.lease_until,
                   s.attempts, s.next_attempt_at, s.payload, s.version,
                   s.active_command_id, s.command_dispatched_at, s.created_at, s.updated_at
       )
       SELECT u.*,
              COALESCE(
                (SELECT json_agg(json_build_object(
                   'step_name', st.step_name,
                   'status', st.status,
                   'result', st.result,
                   'executed_at', st.executed_at
                 ) ORDER BY st.executed_at ASC)
                 FROM payment_saga_steps st
                 WHERE st.saga_id = u.id),
                '[]'::json
              ) AS steps
       FROM updated u`,
      [claimToken, leaseDurationMs.toString(), boundedLimit, filter],
    );

    return res.rows.map((row) => this.mapRow(row, this.mapSteps(row.steps)));
  }

  async tryClaimById(
    id: string,
    claimToken: string,
    leaseDurationMs: number,
    client?: PoolClient,
  ): Promise<PaymentSaga | null> {
    const db = client ?? this.pool;
    const res = await db.query<ClaimedSagaRow>(
      `WITH candidate AS (
         SELECT id
         FROM payment_sagas
         WHERE id = $1
           AND status IN ('RUNNING', 'COMPENSATING')
           AND next_attempt_at <= clock_timestamp()
           AND (lease_until IS NULL OR lease_until < clock_timestamp())
         FOR UPDATE SKIP LOCKED
       ),
       updated AS (
         UPDATE payment_sagas s
         SET claim_token = $2,
             lease_until = clock_timestamp() + ($3 || ' milliseconds')::interval,
             attempts = attempts + 1,
             version = version + 1,
             updated_at = clock_timestamp()
         FROM candidate
         WHERE s.id = candidate.id
         RETURNING s.id, s.current_step, s.status, s.claim_token, s.lease_until,
                   s.attempts, s.next_attempt_at, s.payload, s.version,
                   s.active_command_id, s.command_dispatched_at, s.created_at, s.updated_at
       )
       SELECT u.*,
              COALESCE(
                (SELECT json_agg(json_build_object(
                   'step_name', st.step_name,
                   'status', st.status,
                   'result', st.result,
                   'executed_at', st.executed_at
                 ) ORDER BY st.executed_at ASC)
                 FROM payment_saga_steps st
                 WHERE st.saga_id = u.id),
                '[]'::json
              ) AS steps
       FROM updated u`,
      [id, claimToken, leaseDurationMs.toString()],
    );

    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    return this.mapRow(row, this.mapSteps(row.steps));
  }
}
