import { type DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import type { ResolveDiscrepancyCommand } from './resolve-discrepancy.command';

export class DiscrepancyNotFoundError extends Error {
  constructor(discrepancyId: string) {
    super(`Discrepancy ${discrepancyId} not found`);
    this.name = 'DiscrepancyNotFoundError';
  }
}

export class ResolveDiscrepancyHandler {
  constructor(private readonly discrepancyRepo: DiscrepancyRepositoryPort) {}

  async execute(command: ResolveDiscrepancyCommand): Promise<{ resolved: boolean }> {
    const discrepancy = await this.discrepancyRepo.findById(command.discrepancyId);
    if (!discrepancy) {
      throw new DiscrepancyNotFoundError(command.discrepancyId);
    }

    discrepancy.resolve();
    await this.discrepancyRepo.save(discrepancy);

    return { resolved: true };
  }
}
