const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
declare const idBrand: unique symbol;

export type CompanyId = string & { readonly [idBrand]: "CompanyId" };
export type UserId = string & { readonly [idBrand]: "UserId" };
export type LeaveRequestId = string & { readonly [idBrand]: "LeaveRequestId" };

/** True for a canonical UUID string. */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function parseCompanyId(value: unknown): CompanyId | null {
  return isUuid(value) ? (value as CompanyId) : null;
}

export function parseUserId(value: unknown): UserId | null {
  return isUuid(value) ? (value as UserId) : null;
}

export function parseLeaveRequestId(value: unknown): LeaveRequestId | null {
  return isUuid(value) ? (value as LeaveRequestId) : null;
}
