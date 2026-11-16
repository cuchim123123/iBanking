export type PaymentStep = 1 | 2 | 3;

const STEPS: ReadonlyArray<{ num: PaymentStep; label: string }> = [
  { num: 1, label: 'Accept Terms' },
  { num: 2, label: 'Verify Email OTP' },
  { num: 3, label: 'Settlement' },
];

export function PaymentStepper({
  activeStep,
  terminalOutcome,
}: {
  activeStep: PaymentStep;
  terminalOutcome?: 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
}) {
  return (
    <ol className="stepper" aria-label="Payment authorization steps">
      {STEPS.map((step) => {
        const isTerminalStep =
          step.num === activeStep &&
          (terminalOutcome === 'FAILED' || terminalOutcome === 'EXPIRED');
        const isCompleted =
          step.num < activeStep || (step.num === 3 && terminalOutcome === 'SUCCEEDED');
        const isActive = step.num === activeStep && !isCompleted && !isTerminalStep;

        const modifier = isTerminalStep
          ? ' stepper__item--error'
          : isCompleted
            ? ' stepper__item--done'
            : isActive
              ? ' stepper__item--active'
              : '';

        return (
          <li key={step.num} className={`stepper__item${modifier}`}>
            <span className="stepper__num" aria-hidden="true">
              {isCompleted ? '✓' : step.num}
            </span>
            <span>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
