import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { ReadModelObservabilityService } from '../../infrastructure/observability/read-model-observability.service';

@Injectable()
export class ReadSourceHeaderInterceptor implements NestInterceptor {
  constructor(private readonly observability: ReadModelObservabilityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<{ method?: string }>();
    const response = http.getResponse<{ setHeader?(name: string, value: string): void }>();

    if (request.method !== 'GET') {
      return next.handle();
    }

    return new Observable((subscriber) => {
      void this.observability
        .runWithTrace(async (trace) => {
          await new Promise<void>((resolve, reject) => {
            next
              .handle()
              .pipe(
                tap(() => {
                  if (trace.source && response.setHeader) {
                    response.setHeader('x-read-source', trace.source);
                  }
                }),
              )
              .subscribe({
                next: (value) => subscriber.next(value),
                error: (err) => reject(err),
                complete: () => resolve(),
              });
          });
          subscriber.complete();
        })
        .catch((err) => subscriber.error(err));
    });
  }
}
