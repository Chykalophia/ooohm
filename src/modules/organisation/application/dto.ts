import "server-only";
/** What the organisation use cases and read model hand to other code: plain values, never a table row (ADR-0009). */

/** A company's settings and branding (never the logo's raw bytes). */
export interface CompanyDto {
  id: string;
  name: string;
  timezone: string;
  workingDays: number[];
  allowancePolicy: string;
  /** Full-scrub deletes wait 7 days, with undo. */
  deletionGrace: boolean;
  /** Managers see their direct reports' balances and notes on the team member page. */
  managersSeeDetails: boolean;
  /** Raw stored approval mode; read it through `readApprovalMode`. */
  approvalMode: string;
  /** What employees see of colleagues' time off; read it through `readColleagueVisibility`. */
  colleagueVisibility: string;
  /** Everyone but admins sees only their departments' time off (`calendarScopeFor`). */
  departmentScoping: boolean;
  /** Raw stored appearance; read it through `readAppearance`. */
  theme: string;
  accentColor: string | null;
  corners: string;
  requestStyle: string;
  layout: string;
  /** Describe the logo, whose bytes are read only by `getLogoFile`; read them through `readStoredLogo`. */
  logoSha256: string | null;
  logoType: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
}

/** Partial settings update for a company. */
export interface CompanyPatch {
  name?: string;
  timezone?: string;
  workingDays?: number[];
  allowancePolicy?: string;
  deletionGrace?: boolean;
  managersSeeDetails?: boolean;
  approvalMode?: string;
  colleagueVisibility?: string;
  departmentScoping?: boolean;
  theme?: string;
  accentColor?: string | null;
  corners?: string;
  requestStyle?: string;
  layout?: string;
  /** Set with the four fields that describe it, or all five null. */
  logo?: Uint8Array | null;
  logoSha256?: string | null;
  logoType?: string | null;
  logoWidth?: number | null;
  logoHeight?: number | null;
}

/** A department with its optional manager and coverage limit. */
export interface DepartmentDto {
  id: string;
  name: string;
  managerId: string | null;
  /** Optional coverage limit: at most this many of its people off at once. */
  maxOff: number | null;
}

/** A department for admin screens, with its manager's label and head counts. */
export interface DepartmentWithCountsDto extends DepartmentDto {
  managerName: string | null;
  members: number;
  assigned: number;
}

/** Input for creating a department. */
export interface NewDepartmentInput {
  companyId: string;
  name: string;
}

/** Display fields for a leave type, e.g. to describe an existing request. */
export interface LeaveTypeSummaryDto {
  id: string;
  name: string;
  code: string;
  color: string;
}

/** Display fields plus the settings the allowance policy reads. */
export interface LeaveTypeAllowanceDto extends LeaveTypeSummaryDto {
  countsAgainstAllowance: boolean;
  defaultAllowanceDays: number | null;
  carryoverEnabled: boolean;
  carryoverMaxDays: number | null;
}

/** Allowance leave type view including whether it is archived. */
export interface LeaveTypeAllowanceWithStatusDto extends LeaveTypeAllowanceDto {
  archived: boolean;
}

/** Editable fields for a leave type (without generated/positioning metadata). */
export interface LeaveTypeValues {
  name: string;
  code: string;
  color: string;
  isPaid: boolean;
  countsAgainstAllowance: boolean;
  defaultAllowanceDays: number | null;
  carryoverEnabled: boolean;
  carryoverMaxDays: number | null;
}

/** Every setting the admin screens and balance rules read for a leave type. */
export interface LeaveTypeDto extends LeaveTypeValues {
  id: string;
  sortOrder: number;
  archivedAt: Date | null;
}

/** Input for creating a leave type. */
export interface NewLeaveTypeInput extends LeaveTypeValues {
  companyId: string;
  sortOrder: number;
}

/** Partial update for a leave type. */
export type LeaveTypePatch = Partial<LeaveTypeValues> & { sortOrder?: number; archivedAt?: Date | null };

/** A seniority/classification level for allowance rules. */
export interface LevelDto {
  id: string;
  name: string;
}

/** A level for admin screens, with its head counts. */
export interface LevelWithCountsDto extends LevelDto {
  members: number;
  assigned: number;
}
