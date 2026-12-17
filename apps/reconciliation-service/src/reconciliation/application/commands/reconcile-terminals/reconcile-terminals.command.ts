export class ReconcileTerminalsCommand {
  constructor(
    readonly actor: string,
    readonly cursor: string | null = null,
    readonly scheduled = false,
  ) {}
}
