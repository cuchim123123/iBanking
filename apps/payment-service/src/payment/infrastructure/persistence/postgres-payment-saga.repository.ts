import type { Pool, PoolClient } from 'pg';
import {
  PaymentSaga,
  StaleWorkerError,
  type SagaStatus,
  type SagaStepName,
  type SagaStepRecord,
} from '../../domain';
import type { PaymentSagaRepositoryPort } from '../../application/ports/payment.ports';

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

interface StepRow {
  step_name: SagaStepName;
  status: 'PENDING' | 'EXECUTED' | 'COMPENSATED' | 'FAILED';
  result: unknown;
  executed_at: Date;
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

  private async fetchSteps(sagaId: string, client?: PoolClient): Promise<SagaStepRecord[]> {
    const db = client ?? this.pool;
    const res = await db.query<StepRow>(
      `SELECT step_name, status, result, executed_at
       FROM payment_saga_steps
       WHERE saga_id = $1
       ORDER BY executed_at ASC`,
      [sagaId],
    );
    return res.rows.map((row) => ({
      stepName: row.step_name,
      status: row.status,
      result: row.result,
      executedAt: row.executed_at,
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
    const res = await db.query<SagaRow>(
      `SELECT id, current_step, status, claim_token, lease_until,
              attempts, next_attempt_at, payload, version,
              active_command_id, command_dispatched_at, created_at, updated_at
       FROM payment_sagas WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const steps = await this.fetchSteps(id, client);
    return this.mapRow(res.rows[0]!, steps);
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<PaymentSaga | null> {
    const res = await client.query<SagaRow>(
      `SELECT id, current_step, status, claim_token, lease_until,
              attempts, next_attempt_at, payload, version,
              active_command_id, command_dispatched_at, created_at, updated_at
       FROM payment_sagas WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const steps = await this.fetchSteps(id, client);
    return this.mapRow(res.rows[0]!, steps);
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

  async update(saga: PaymentSaga, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE payment_sagas
       SET current_step = $2, status = $3, claim_token = $4,
           lease_until = $5, attempts = $6, next_attempt_at = $7,
           payload = $8, version = version + 1, updated_at = $9,
           active_command_id = $12, command_dispatched_at = $13
       WHERE id = $1
         AND claim_token IS NOT DISTINCT FROM $10
         AND version = $11`,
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
      ],
    );

    if (res.rowCount === 0) {
      throw new StaleWorkerError(saga.id);
    }

    await this.persistSteps(saga, client);
    saga.commitVersion();
  }

  private async persistSteps(saga: PaymentSaga, client: PoolClient): Promise<void> {
    for (const step of saga.stepHistory) {
      await client.query(
        `INSERT INTO payment_saga_steps (saga_id, step_name, status, result, executed_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (saga_id, step_name)
         DO UPDATE SET status = EXCLUDED.status,
                       result = EXCLUDED.result,
                       executed_at = EXCLUDED.executed_at`,
        [
          saga.id,
          step.stepName,
          step.status,
          step.result ? JSON.stringify(step.result) : null,
          step.executedAt,
        ],
      );
    }
  }

  async claimNextRunnable(
    claimToken: string,
    leaseDurationMs: number,
    client?: PoolClient,
  ): Promise<PaymentSaga | null> {
    const db = client ?? this.pool;
    const res = await db.query<ClaimedSagaRow>(
      `WITH candidate AS (
         SELECT id
         FROM payment_sagas
         WHERE status IN ('RUNNING', 'COMPENSATING')
           AND next_attempt_at <= clock_timestamp()
           AND (lease_until IS NULL OR lease_until < clock_timestamp())
         ORDER BY next_attempt_at ASC, id ASC
         LIMIT 1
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
      [claimToken, leaseDurationMs.toString()],
    );

    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    return this.mapRow(row, this.mapSteps(row.steps));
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
