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

export class PostgresPaymentSagaRepository implements PaymentSagaRepositoryPort {
  constructor(private readonly pool: Pool) {}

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

    saga.commitVersion();
    await this.persistSteps(saga, client);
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
    client: PoolClient,
  ): Promise<PaymentSaga | null> {
    const candidateRes = await client.query<{ id: string }>(
      `SELECT id
       FROM payment_sagas
       WHERE status IN ('RUNNING', 'COMPENSATING')
         AND next_attempt_at <= clock_timestamp()
         AND (lease_until IS NULL OR lease_until < clock_timestamp())
       ORDER BY next_attempt_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );

    if (candidateRes.rows.length === 0) return null;
    const targetId = candidateRes.rows[0]!.id;

    const updateRes = await client.query<SagaRow>(
      `UPDATE payment_sagas
       SET claim_token = $1,
           lease_until = clock_timestamp() + ($2 || ' milliseconds')::interval,
           attempts = attempts + 1,
           version = version + 1,
           updated_at = clock_timestamp()
       WHERE id = $3
       RETURNING id, current_step, status, claim_token, lease_until,
                 attempts, next_attempt_at, payload, version,
                 active_command_id, command_dispatched_at, created_at, updated_at`,
      [claimToken, leaseDurationMs.toString(), targetId],
    );

    if (updateRes.rows.length === 0) return null;
    const steps = await this.fetchSteps(targetId, client);
    return this.mapRow(updateRes.rows[0]!, steps);
  }
}
