export class DomainInvariantViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainInvariantViolation';
    Object.setPrototypeOf(this, DomainInvariantViolation.prototype);
  }
}
