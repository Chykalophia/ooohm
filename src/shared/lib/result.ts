import { DomainError, isDomainError, type DomainErrorCode, type DomainErrorDetails } from "@/domain/errors";

export type AppError = {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: DomainErrorDetails;
};

export type ServiceResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AppError };

export function ok<T>(value: T): ServiceResult<T> {
  return { ok: true, value };
}

export function err(error: AppError): ServiceResult<never> {
  return { ok: false, error };
}

export function isOk<T>(result: ServiceResult<T>): result is { readonly ok: true; readonly value: T } {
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

export function isServiceResult(value: unknown): value is ServiceResult<unknown> {
  if (typeof value !== "object" || value === null || !("ok" in value)) return false;
  if (value.ok === true) return "value" in value;
  if (value.ok !== false || !("error" in value) || typeof value.error !== "object" || value.error === null) return false;
  return "code" in value.error && typeof value.error.code === "string" && "message" in value.error && typeof value.error.message === "string";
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
