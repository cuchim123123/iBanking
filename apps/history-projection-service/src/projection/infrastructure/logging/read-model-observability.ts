import { Injectable, Logger } from '@nestjs/common';
import type {
  ReadModelObservabilityPort,
  ReadModelQueryKind,
  ReadModelSource,
} from '../../application/ports/read-model-watermark.port';

@Injectable()
export class ReadModelObservability implements ReadModelObservabilityPort {
  private readonly logger = new Logger(ReadModelObservability.name);

  recordReadRoute(query: ReadModelQueryKind, source: ReadModelSource, reason?: string): void {
    this.logger.debug({ event: 'payment_read_routed', query, source, reason });
  }
}
