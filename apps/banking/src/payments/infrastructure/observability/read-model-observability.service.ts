import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Logger } from '@nestjs/common';
import type {
  ReadModelObservabilityPort,
  ReadModelQueryKind,
  ReadModelSource,
} from '../../application/ports/dao/read-model-watermark.port';

export interface ReadRouteTrace {
  source?: ReadModelSource;
  reason?: string;
}

@Injectable()
export class ReadModelObservabilityService implements ReadModelObservabilityPort {
  private readonly logger = new Logger(ReadModelObservabilityService.name);
  private readonly traceStorage = new AsyncLocalStorage<ReadRouteTrace>();
  private shadowDriftCount = 0;

  runWithTrace<T>(work: (trace: ReadRouteTrace) => Promise<T>): Promise<T> {
    const trace: ReadRouteTrace = {};
    return this.traceStorage.run(trace, () => work(trace));
  }

  recordReadRoute(query: ReadModelQueryKind, source: ReadModelSource, reason?: string): void {
    const trace = this.traceStorage.getStore();
    if (trace) {
      trace.source = source;
      if (reason !== undefined) {
        trace.reason = reason;
      }
    }
    if (source === 'write-fallback') {
      this.logger.warn(`CQRS read fallback query=${query} reason=${reason ?? 'unknown'}`);
    }
  }

  recordShadowDrift(query: ReadModelQueryKind, payerId: string, detail: string): void {
    this.shadowDriftCount += 1;
    this.logger.warn(
      `[SHADOW_DRIFT] count=${this.shadowDriftCount} query=${query} payerId=${payerId} detail=${detail}`,
    );
  }

  getShadowDriftCount(): number {
    return this.shadowDriftCount;
  }
}
