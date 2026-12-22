import { DomainError, isDomainError, type DomainErrorCode, type DomainErrorDetails } from "@/domain/errors";

export type AppError = {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: DomainErrorDetails;
};

/**
 * Marks a result made by `ok` or `err`. The brand is a type only, so nothing else can make a value
 * that type-checks as a `ServiceResult`. At run time `isServiceResult` asks a module-private set
 * that only `ok` and `err` add to, so no other object can pass, not even one given a copied key:
 * a DTO or a client's JSON shaped `{ ok, value }` or `{ ok: false, error }` stays plain data, and
 * so does a copy of a result (spread, `structuredClone`). Pass results on as they are. The set
 * holds results weakly and adds no property, so equality checks and JSON see the plain shape.
 * The action pipeline and the API handler check it at run time too: a value that is not a real
 * result (reachable only through a type escape) is an unexpected failure, never read as a refusal.
 */
declare const SERVICE_RESULT: unique symbol;
type Branded = { readonly [SERVICE_RESULT]: true };

export type Ok<T> = { readonly ok: true; readonly value: T } & Branded;
export type Err = { readonly ok: false; readonly error: AppError } & Branded;
export type ServiceResult<T> = Ok<T> | Err;

const madeHere = new WeakSet<object>();

function branded<R extends object>(result: R): R & Branded {
  madeHere.add(result);
  return result as R & Branded;
}

export function ok<T>(value: T): ServiceResult<T> {
  return branded({ ok: true as const, value });
}

export function err(error: AppError): ServiceResult<never> {
  return branded({ ok: false as const, error });
}

export function isOk<T>(result: ServiceResult<T>): result is Ok<T> {
  return result.ok;
}

export function map<T, U>(result: ServiceResult<T>, transform: (value: T) => U): ServiceResult<U> {
  return result.ok ? ok(transform(result.value)) : result;
}

export function fromDomainError(error: unknown): ServiceResult<never> {
  if (!isDomainError(error)) throw error;
  return err({
    code: error.code,
    message: error.message,
    ...(error.details ? { details: error.details } : {}),
  });
}

/** Whether `value` is a result made by `ok` or `err` (never a look-alike object). */
export function isServiceResult(value: unknown): value is ServiceResult<unknown> {
  return typeof value === "object" && value !== null && madeHere.has(value);
}

/**
 * Runs a use case's body and turns an expected failure (a thrown `DomainError`) into an `err`
 * value; anything else still throws. Call it outside the unit of work, so the transaction has
 * already rolled back by the time the error becomes a value (ADR-0003).
 */
export async function attempt<T>(work: () => Promise<T>): Promise<ServiceResult<T>> {
  try {
    return ok(await work());
  } catch (error) {
    return fromDomainError(error);
  }
}

/** The value of an `ok`, or the failure thrown again as the `DomainError` it came from. */
export function unwrap<T>(result: ServiceResult<T>): T {
  if (result.ok) return result.value;
  throw new DomainError(result.error.code, result.error.message, result.error.details);
}
