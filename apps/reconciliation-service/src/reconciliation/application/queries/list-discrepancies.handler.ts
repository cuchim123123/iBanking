import { Inject, Injectable } from '@nestjs/common';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from '../ports/repositories/discrepancy.repository.port';
import type { ListDiscrepanciesQuery } from './list-discrepancies.query';

export interface DiscrepancyDto {
  id: string;
  paymentId: string;
  discrepancyType: string;
  details: Record<string, unknown>;
  resolved: boolean;
  detectedAt: string;
}

@Injectable()
export class ListDiscrepanciesHandler {
  constructor(
    @Inject(DISCREPANCY_REPOSITORY_PORT)
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(query: ListDiscrepanciesQuery): Promise<DiscrepancyDto[]> {
    const items = await this.discrepancyRepo.listUnresolved(query.limit);
    return items.map((item) => ({
      id: item.id,
      paymentId: item.paymentId,
      discrepancyType: item.discrepancyType,
      details: item.details,
      resolved: item.resolved,
      detectedAt: item.detectedAt.toISOString(),
    }));
  }
}
