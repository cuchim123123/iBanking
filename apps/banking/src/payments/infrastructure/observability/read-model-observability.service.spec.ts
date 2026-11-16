import { describe, expect, it } from 'vitest';
import { ReadModelObservabilityService } from './read-model-observability.service';

describe('ReadModelObservabilityService', () => {
  it('tracks AsyncLocalStorage route source per request context and shadow drift count', async () => {
    const service = new ReadModelObservabilityService();

    const captured = await service.runWithTrace(async (trace) => {
      service.recordReadRoute('history', 'read-db');
      return trace;
    });

    expect(captured.source).toBe('read-db');
    expect(service.getShadowDriftCount()).toBe(0);

    service.recordShadowDrift('status', 'payer-1', 'Parity mismatch');
    expect(service.getShadowDriftCount()).toBe(1);
  });
});
