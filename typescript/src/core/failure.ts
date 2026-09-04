/** Closed failure family. A failure is a plain value; core never throws it. */

export interface Failure<Code extends string = string> {
  readonly failure: true;
  readonly family: string;
  readonly code: Code;
  readonly message: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

export interface FailureFamily<Code extends string> {
  readonly name: string;
  readonly codes: readonly Code[];
  fail(code: Code, message: string, context?: Record<string, unknown>): Failure<Code>;
  is(value: unknown): value is Failure<Code>;
}

export function isFailure(value: unknown): value is Failure {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { failure?: unknown }).failure === true &&
    typeof (value as { code?: unknown }).code === 'string' &&
    typeof (value as { family?: unknown }).family === 'string'
  );
}

export function defineFailureFamily<const Code extends string>(
  name: string,
  codes: readonly Code[],
): FailureFamily<Code> {
  const set: ReadonlySet<string> = new Set(codes);
  return {
    name,
    codes,
    fail(code, message, context) {
      return context === undefined
        ? { failure: true, family: name, code, message }
        : { failure: true, family: name, code, message, context };
    },
    is(value): value is Failure<Code> {
      return isFailure(value) && value.family === name && set.has(value.code);
    },
  };
}

/** Shell-side only: lift a failure value into an exception at a declared boundary. */
export class FailureError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(`${failure.family}/${failure.code}: ${failure.message}`);
    this.name = 'FailureError';
    this.failure = failure;
  }
}
