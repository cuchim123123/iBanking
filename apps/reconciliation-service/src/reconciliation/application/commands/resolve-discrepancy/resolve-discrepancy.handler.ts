import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from '../../ports/repositories/discrepancy.repository.port';
import type { ResolveDiscrepancyCommand } from './resolve-discrepancy.command';

@Injectable()
export class ResolveDiscrepancyHandler {
  constructor(
    @Inject(DISCREPANCY_REPOSITORY_PORT)
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(command: ResolveDiscrepancyCommand): Promise<{ resolved: boolean }> {
    const discrepancy = await this.discrepancyRepo.findById(command.discrepancyId);
    if (!discrepancy) {
      throw new NotFoundException(`Discrepancy ${command.discrepancyId} not found`);
    }

    discrepancy.resolve();
    await this.discrepancyRepo.save(discrepancy);

    return { resolved: true };
  }
}
