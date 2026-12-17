import type { Pool, PoolClient } from 'pg';
import { Discrepancy } from '../../domain/entities/discrepancy.entity';
import type { DiscrepancyType } from '../../domain/value-objects/discrepancy-type.vo';
import type { DiscrepancyRepositoryPort } from '../../application/ports/repositories/discrepancy.repository.port';

interface DiscrepancyRow {
  id: string;
  payment_id: string;
  discrepancy_type: DiscrepancyType;
  details: Record<string, unknown> | string;
  resolved: boolean;
  detected_at: Date;
}

export class PostgresDiscrepancyRepository implements DiscrepancyRepositoryPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async save(discrepancy: Discrepancy): Promise<void> {
    await this.client.query(
      `INSERT INTO reconciliation_discrepancies (
        id, payment_id, discrepancy_type, details, resolved, detected_at, resolved_at
      ) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 THEN clock_timestamp() ELSE NULL END)
      ON CONFLICT (id) DO UPDATE
      SET resolved = EXCLUDED.resolved,
          details = EXCLUDED.details,
          resolved_at = CASE
            WHEN EXCLUDED.resolved AND reconciliation_discrepancies.resolved_at IS NULL THEN clock_timestamp()
            ELSE reconciliation_discrepancies.resolved_at
          END`,
      [
        discrepancy.id,
        discrepancy.paymentId,
        discrepancy.discrepancyType,
        JSON.stringify(discrepancy.details),
        discrepancy.resolved,
        discrepancy.detectedAt,
      ],
    );
  }

  async saveBatch(discrepancies: readonly Discrepancy[]): Promise<void> {
    if (discrepancies.length === 0) return;
    // Deduplicate by id keeping the latest state to avoid multi-update conflict in one statement.
    const latestById = new Map<string, Discrepancy>();
    for (const item of discrepancies) {
      latestById.set(item.id, item);
    }
    const items = Array.from(latestById.values());
    await this.client.query(
      `INSERT INTO reconciliation_discrepancies (
         id, payment_id, discrepancy_type, details, resolved, detected_at, resolved_at
       )
       SELECT u.id, u.payment_id, u.discrepancy_type, u.details, u.resolved, u.detected_at,
              CASE WHEN u.resolved THEN clock_timestamp() ELSE NULL END
       FROM unnest(
         $1::uuid[], $2::uuid[], $3::text[], $4::jsonb[], $5::boolean[], $6::timestamptz[]
       ) AS u(id, payment_id, discrepancy_type, details, resolved, detected_at)
       ON CONFLICT (id) DO UPDATE
       SET resolved = EXCLUDED.resolved,
           details = EXCLUDED.details,
           resolved_at = CASE
             WHEN EXCLUDED.resolved AND reconciliation_discrepancies.resolved_at IS NULL THEN clock_timestamp()
             ELSE reconciliation_discrepancies.resolved_at
           END`,
      [
        items.map((d) => d.id),
        items.map((d) => d.paymentId),
        items.map((d) => d.discrepancyType),
        items.map((d) => JSON.stringify(d.details)),
        items.map((d) => d.resolved),
        items.map((d) => d.detectedAt),
      ],
    );
  }

  async insertNewOpenBatch(discrepancies: readonly Discrepancy[]): Promise<void> {
    if (discrepancies.length === 0) return;
    await this.client.query(
      `INSERT INTO reconciliation_discrepancies (id, payment_id, discrepancy_type, details, resolved, detected_at)
       SELECT u.id, u.payment_id, u.discrepancy_type, u.details, false, u.detected_at
       FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::jsonb[], $5::timestamptz[])
         AS u(id, payment_id, discrepancy_type, details, detected_at)
       ON CONFLICT (payment_id, discrepancy_type) WHERE resolved = false DO NOTHING`,
      [
        discrepancies.map((d) => d.id),
        discrepancies.map((d) => d.paymentId),
        discrepancies.map((d) => d.discrepancyType),
        discrepancies.map((d) => JSON.stringify(d.details)),
        discrepancies.map((d) => d.detectedAt),
      ],
    );
  }

  async findById(id: string): Promise<Discrepancy | null> {
    const res = await this.client.query<DiscrepancyRow>(
      `SELECT id, payment_id, discrepancy_type, details, resolved, detected_at
       FROM reconciliation_discrepancies
       WHERE id = $1`,
      [id],
    );

    if (res.rows.length === 0) {
      return null;
    }
    return this.mapRow(res.rows[0]!);
  }

  async findByPaymentIdAndType(
    paymentId: string,
    type: DiscrepancyType,
  ): Promise<Discrepancy | null> {
    const res = await this.client.query<DiscrepancyRow>(
      `SELECT id, payment_id, discrepancy_type, details, resolved, detected_at
       FROM reconciliation_discrepancies
       WHERE payment_id = $1 AND discrepancy_type = $2 AND resolved = false
       ORDER BY detected_at DESC
       LIMIT 1`,
      [paymentId, type],
    );

    if (res.rows.length === 0) {
      return null;
    }
    return this.mapRow(res.rows[0]!);
  }

  async findOpenByPaymentIdsAndTypes(
    paymentIds: readonly string[],
    types: readonly DiscrepancyType[],
  ): Promise<Discrepancy[]> {
    if (paymentIds.length === 0 || types.length === 0) return [];
    const res = await this.client.query<DiscrepancyRow>(
      `SELECT DISTINCT ON (payment_id, discrepancy_type)
              id, payment_id, discrepancy_type, details, resolved, detected_at
       FROM reconciliation_discrepancies
       WHERE payment_id = ANY($1::uuid[])
         AND discrepancy_type = ANY($2::text[])
         AND resolved = false
       ORDER BY payment_id, discrepancy_type, detected_at DESC`,
      [Array.from(new Set(paymentIds)), Array.from(new Set(types))],
    );
    return res.rows.map((row) => this.mapRow(row));
  }

  async listUnresolved(limit = 50): Promise<Discrepancy[]> {
    const res = await this.client.query<DiscrepancyRow>(
      `SELECT id, payment_id, discrepancy_type, details, resolved, detected_at
       FROM reconciliation_discrepancies
       WHERE resolved = false
       ORDER BY detected_at DESC
       LIMIT $1`,
      [limit],
    );

    return res.rows.map((row) => this.mapRow(row));
  }

  async countUnresolved(): Promise<number> {
    const res = await this.client.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM reconciliation_discrepancies
       WHERE resolved = false`,
    );
    return parseInt(res.rows[0]?.count ?? '0', 10);
  }

  private mapRow(row: DiscrepancyRow): Discrepancy {
    const details =
      typeof row.details === 'string'
        ? (JSON.parse(row.details) as Record<string, unknown>)
        : (row.details ?? {});

    return Discrepancy.reconstitute({
      id: row.id,
      paymentId: row.payment_id,
      discrepancyType: row.discrepancy_type,
      details,
      resolved: row.resolved,
      detectedAt: row.detected_at,
    });
  }
}
