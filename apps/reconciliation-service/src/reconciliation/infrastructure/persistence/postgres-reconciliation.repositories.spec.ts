import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { PostgresReconciliationAuditRepository } from './postgres-reconciliation-audit.repository';
import { PostgresDiscrepancyRepository } from './postgres-discrepancy.repository';
import { ReconciliationPageRecord } from '../../application/records/reconciliation-page.record';
import { Discrepancy } from '../../domain/entities/discrepancy.entity';

describe('Postgres Reconciliation Repositories', () => {
  describe('PostgresReconciliationAuditRepository', () => {
    it('records and retrieves the latest reconciliation page', async () => {
      const recordedAt = new Date();
      const mockQuery = vi.fn().mockImplementation((queryText: string) => {
        if (queryText.includes('INSERT INTO reconciliation_pages')) {
          return Promise.resolve({ rows: [] });
        }
        if (queryText.includes('AS quarantine_count')) {
          return Promise.resolve({
            rows: [
              {
                id: 'page-1',
                actor: 'admin',
                input_cursor: 'cur-1',
                next_cursor: 'cur-2',
                matched: 5,
                quarantined: 1,
                recorded_at: recordedAt,
                quarantine_count: '3',
              },
            ],
          });
        }
        if (queryText.includes('SELECT id, actor, input_cursor')) {
          return Promise.resolve({
            rows: [
              {
                id: 'page-1',
                actor: 'admin',
                input_cursor: 'cur-1',
                next_cursor: 'cur-2',
                matched: 5,
                quarantined: 1,
                recorded_at: recordedAt,
              },
            ],
          });
        }
        if (queryText.includes('SELECT count(*)::text AS count FROM settlement_quarantine')) {
          return Promise.resolve({ rows: [{ count: '3' }] });
        }
        return Promise.resolve({ rows: [] });
      });

      const mockPool = { query: mockQuery } as unknown as Pool;
      const repo = new PostgresReconciliationAuditRepository(mockPool);

      const page = ReconciliationPageRecord.create({
        id: '00000000-0000-4000-8000-000000000001',
        recordedAt: new Date('2026-12-17T00:00:00Z'),
        actor: 'admin',
        inputCursor: 'cur-1',
        nextCursor: 'cur-2',
        matched: 5,
        quarantined: 1,
      });

      await repo.record(page);
      expect(mockQuery).toHaveBeenCalled();

      const status = await repo.getStatus();
      expect(status.lastPage?.id).toBe('page-1');
      expect(status.lastPage?.matched).toBe(5);
      expect(status.quarantineCount).toBe(3);
    });
  });

  describe('PostgresDiscrepancyRepository', () => {
    it('saves, finds, lists, and counts discrepancies', async () => {
      const detectedAt = new Date();
      const mockQuery = vi.fn().mockImplementation((queryText: string) => {
        if (queryText.includes('INSERT INTO reconciliation_discrepancies')) {
          return Promise.resolve({ rows: [] });
        }
        if (queryText.includes('WHERE id = $1')) {
          return Promise.resolve({
            rows: [
              {
                id: 'disc-1',
                payment_id: 'pay-1',
                discrepancy_type: 'ACCOUNTING_LAG_ALERT',
                details: JSON.stringify({ lag: 80 }),
                resolved: false,
                detected_at: detectedAt,
              },
            ],
          });
        }
        if (queryText.includes('WHERE payment_id = $1 AND discrepancy_type = $2')) {
          return Promise.resolve({
            rows: [
              {
                id: 'disc-1',
                payment_id: 'pay-1',
                discrepancy_type: 'ACCOUNTING_LAG_ALERT',
                details: { lag: 80 },
                resolved: false,
                detected_at: detectedAt,
              },
            ],
          });
        }
        if (queryText.includes('WHERE resolved = false') && queryText.includes('SELECT count(*)')) {
          return Promise.resolve({ rows: [{ count: '2' }] });
        }
        if (queryText.includes('WHERE resolved = false')) {
          return Promise.resolve({
            rows: [
              {
                id: 'disc-1',
                payment_id: 'pay-1',
                discrepancy_type: 'ACCOUNTING_LAG_ALERT',
                details: { lag: 80 },
                resolved: false,
                detected_at: detectedAt,
              },
            ],
          });
        }
        return Promise.resolve({ rows: [] });
      });

      const mockPool = { query: mockQuery } as unknown as Pool;
      const repo = new PostgresDiscrepancyRepository(mockPool);

      const discrepancy = Discrepancy.create({
        paymentId: 'pay-1',
        discrepancyType: 'ACCOUNTING_LAG_ALERT',
        details: { lag: 80 },
      });

      await repo.save(discrepancy);
      expect(mockQuery).toHaveBeenCalled();

      const foundById = await repo.findById('disc-1');
      expect(foundById?.id).toBe('disc-1');
      expect(foundById?.details).toEqual({ lag: 80 });

      const foundByPayment = await repo.findByPaymentIdAndType('pay-1', 'ACCOUNTING_LAG_ALERT');
      expect(foundByPayment?.id).toBe('disc-1');

      const count = await repo.countUnresolved();
      expect(count).toBe(2);

      const list = await repo.listUnresolved(10);
      expect(list).toHaveLength(1);
    });
  });
});
