import type { Actor, Role } from "@/domain/actor";
import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { type ApprovalCandidate, type ApprovalRule, approvalRuleFor, readApprovalMode } from "@/modules/approvals/domain";
import type { LeaveAssessment } from "@/modules/balances";
import type { SubmitLeavePorts } from "@/modules/leave/application/submit-leave-request";
import type { StoredLeaveRequest } from "@/modules/leave/ports";

export interface Member {
  id: string;
  name: string;
  email: string;
  isActive?: boolean;
  role?: Role;
  canSelfApprove?: boolean;
  managerId?: string | null;
}

/**
 * A company in memory for the submit use case. Routing runs the real approval rules over the
 * people (manager, else the longest-standing other admin), as the Drizzle side does, and `rule`
 * replaces the company's mode just as `submitLeaveRequest`'s does. `calls` lists each question
 * asked, in order, so a test can pin the lock order; `stored` and `recorded` are what was written.
 */
export function createSubmitWorld(options: {
  people: Member[];
  settings?: { approvalMode: string } | null;
  leaveTypes?: Record<string, string>;
  /** Requests the requester already made inside the rate-limit window. */
  recent?: number;
  /** Makes the assessment refuse with this code (e.g. `insufficient_balance`). */
  assessFails?: DomainErrorCode;
  /** Who else is off, as the line the reader is shown. */
  alsoOff?: string | null;
  /** Approve links are signed only when the deployment has a link key. */
  noLinkKey?: boolean;
  /** Makes the compare-and-set to `approved` lose, as when another change moved the row first. */
  loseRace?: boolean;
  rule?: ApprovalRule;
}) {
  const calls: string[] = [];
  const stored: (StoredLeaveRequest & { charges: LeaveAssessment["charges"] })[] = [];
  const recorded: { event: string; before: StoredLeaveRequest | null; after: StoredLeaveRequest }[] = [];
  const people = new Map(options.people.map((p, i) => [p.id, { ...p, createdAt: new Date(Date.UTC(2020, 0, 1 + i)) }]));
  const settings = options.settings === undefined ? { approvalMode: "required" } : options.settings;
  const find = (id: string | null | undefined) => (id ? people.get(id) : undefined);
  const candidate = (id: string | null | undefined): ApprovalCandidate | null => {
    const p = find(id);
    return p ? { id: p.id, isActive: p.isActive !== false, createdAt: p.createdAt } : null;
  };
  const asked = <T>(name: string, value: T): T => {
    calls.push(name);
    return value;
  };

  const ports = (actor: Actor): SubmitLeavePorts<StoredLeaveRequest, Member & { isActive: boolean }> => ({
    shareLockCompany: async () => asked("shareLockCompany", undefined),
    lockRequester: async () => {
      const me = people.get(actor.id);
      return asked("lockRequester", me && { ...me, isActive: me.isActive !== false });
    },
    countRecentRequests: async () => asked("countRecentRequests", options.recent ?? 0),
    assess: async (draft) => {
      calls.push("assess");
      if (options.assessFails) throw new DomainError(options.assessFails);
      const range = { startDate: draft.startDate, endDate: draft.endDate || draft.startDate, dayPortion: draft.dayPortion };
      const charges = [{ year: Number(range.startDate.slice(0, 4)), days: 3, before: { tracked: false as const, used: 0, pending: 0 } }];
      return { range, leaveType: { id: draft.leaveTypeId, name: options.leaveTypes?.[draft.leaveTypeId] ?? "Time off" }, days: 3, charges };
    },
    companySettings: async () => asked("companySettings", settings ?? undefined),
    route: async (requester, company) => {
      calls.push("route");
      const rule = options.rule ?? approvalRuleFor(readApprovalMode(company.approvalMode));
      const admins = [...people.values()].filter((p) => p.role === "admin").map((p) => candidate(p.id) as ApprovalCandidate);
      const self = { id: requester.id, role: requester.role ?? "employee", canSelfApprove: requester.canSelfApprove ?? false, managerId: requester.managerId ?? null };
      const manager = requester.managerId && requester.managerId !== requester.id ? candidate(requester.managerId) : null;
      return rule.resolve({ requester: self, manager, departmentManager: null, admins });
    },
    insertRequest: async (request, charges) => {
      const row = { ...request, id: `request-${stored.length + 1}`, decidedAt: null, decisionNote: null };
      stored.push({ ...row, charges });
      return asked("insertRequest", row);
    },
    setApproved: async (created, decidedAt) => {
      calls.push("setApproved");
      const i = stored.findIndex((r) => r.id === created.id && r.status === "pending");
      if (options.loseRace || i < 0) return undefined;
      const { charges, ...row } = { ...stored[i]!, status: "approved" as const, decidedAt };
      stored[i] = { ...row, charges };
      return row;
    },
    recordChange: async (event, before, after) => {
      recorded.push({ event, before, after });
    },
    contacts: async (ids) =>
      new Map(ids.flatMap((id) => (id && people.get(id) && people.get(id)?.isActive !== false ? [[id, people.get(id) as Member] as const] : []))),
    alsoOffLine: async () => options.alsoOff ?? null,
    approveLink: (requestId, approverId) => (options.noLinkKey ? null : `https://x/approve/${requestId}.${approverId}`),
  });
  return { calls, stored, recorded, ports };
}
