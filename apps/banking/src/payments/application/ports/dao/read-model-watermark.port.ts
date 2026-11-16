export const WRITE_PAYER_WATERMARK_PORT = Symbol('WRITE_PAYER_WATERMARK_PORT');
export const READ_PROJECTION_WATERMARK_PORT = Symbol('READ_PROJECTION_WATERMARK_PORT');
export const READ_MODEL_OBSERVABILITY_PORT = Symbol('READ_MODEL_OBSERVABILITY_PORT');

export type ReadModelQueryKind = 'history' | 'status' | 'timeline';
export type ReadModelSource = 'write-configured' | 'read-db' | 'write-fallback';

export interface WritePayerWatermarkPort {
  findLastSeq(payerId: string): Promise<bigint>;
}

export interface ReadProjectionWatermarkSnapshot {
  readonly maxContiguousSeq: bigint;
  readonly generation: number;
}

export interface ReadProjectionWatermarkPort {
  isAvailable(): boolean;
  findWatermark(payerId: string): Promise<ReadProjectionWatermarkSnapshot | null>;
}

export interface ReadModelObservabilityPort {
  recordReadRoute(query: ReadModelQueryKind, source: ReadModelSource, reason?: string): void;
  recordShadowDrift(query: ReadModelQueryKind, payerId: string, detail: string): void;
}
