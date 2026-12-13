import { isDomainError, type DomainErrorCode, type DomainErrorDetails } from "@/domain/errors";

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
