export class LoginCommand {
  constructor(readonly data: { readonly username: string; readonly password: string }) {}
}
