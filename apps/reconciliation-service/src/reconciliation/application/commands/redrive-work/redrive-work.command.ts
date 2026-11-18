export class RedriveWorkCommand {
  constructor(
    readonly workId: string,
    readonly serviceName: string,
    readonly actor: string,
    readonly reason: string,
    readonly previousAttempts: number = 0,
  ) {}
}
