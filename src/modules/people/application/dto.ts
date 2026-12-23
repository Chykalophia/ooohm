import "server-only";
/** What the people module hands to other code: plain values, never a table row (ADR-0009). */
import type { Role } from "@/domain/actor";
import type { PageRequest } from "@/domain/paging";

/** A person of a company, with every field the admin screens and cross-module callers read. */
export interface PersonDto {
  id: string;
  name: string;
  email: string;
  role: Role;
  departmentId: string | null;
  levelId: string | null;
  managerId: string | null;
  canSelfApprove: boolean;
  isActive: boolean;
  createdAt: Date;
  /** When a full scrub waiting out the company's grace period may run; `null` when none is scheduled. */
  scrubScheduledAt: Date | null;
}

/** A person together with their company id (as looked up by email across companies). */
export interface PersonWithCompanyDto extends PersonDto {
  companyId: string | null;
}

/** The routing and membership fields of a company member. */
export interface PersonMemberDto {
  id: string;
  role: Role;
  canSelfApprove: boolean;
  managerId: string | null;
  departmentId: string | null;
  isActive: boolean;
  createdAt: Date;
}

/** An active member's identity and creation timestamp (for rollover ordering). */
export interface ActiveMemberDto {
  id: string;
  createdAt: Date;
}

/** Contact fields for notification recipients. */
export interface PersonContactDto {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
}

/** A member's display fields for pickers and audit log naming. */
export interface PersonNameDto {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  role: Role;
  deleted: boolean;
}

/** Fields used to build an `Actor` from a signed link without a session. */
export interface PersonActorDto {
  id: string;
  companyId: string | null;
  role: Role;
  canSelfApprove: boolean;
  isActive: boolean;
}

/** Counts of sign-in credentials and feed links removed by `deleteSignInOf`. */
export interface DeletedSignInCountsDto {
  sessions: number;
  accounts: number;
  passkeys: number;
  verifications: number;
  calendarFeeds: number;
}

/** Fields accepted when creating a person row. */
export interface InsertPersonInput {
  id: string;
  companyId: string;
  email: string;
  name: string;
  role: Role;
  departmentId: string | null;
  levelId?: string | null | undefined;
  managerId: string | null;
  canSelfApprove: boolean;
  /** Defaults to true (an admin's invite); an inbound sync may create people inactive. */
  isActive?: boolean;
}

/** Fields accepted when updating a person row. */
export interface UpdatePersonInput {
  name?: string | undefined;
  role?: Role | undefined;
  departmentId?: string | null | undefined;
  levelId?: string | null | undefined;
  managerId?: string | null | undefined;
  canSelfApprove?: boolean | undefined;
  isActive?: boolean | undefined;
}

/** Which people the admin list shows. */
export interface PeopleFilter {
  /** Matched against name and email, case-insensitively, as a substring. */
  query?: string | undefined;
  status: "active" | "inactive" | "all";
  departmentId?: string | undefined;
  /** The page: after or before a `[lower(name), email]` key; the first when absent. */
  page?: PageRequest | undefined;
}

/** The company summary returned after `beginAdminChange` locks the company. */
export interface LockedCompanyDto {
  id: string;
  name: string;
  timezone: string;
}
