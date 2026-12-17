import { type ServiceResult, unwrap } from "@/shared/lib/result";

/**
 * A use case's result as the value it carries, or the failure thrown again as the
 * `DomainError` it came from. Lets a test that wants the success path (or that asserts
 * the error with `rejectsWith`) read the same as before the use case returned a `ServiceResult`.
 */
export async function unwrapped<T>(result: Promise<ServiceResult<T>>): Promise<T> {
  return unwrap(await result);
}
