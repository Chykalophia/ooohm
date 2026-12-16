import type { Actor } from "@/domain/actor";
import { type AllowanceDefaults, typeDefaults } from "@/modules/balances/application/balances";
import type { StoredAllowance } from "@/modules/balances/ports";
import type { BookedRow, RecountLeaveType, RecountPorts } from "@/modules/leave/application/recount-leave-core";
import type { YearDays } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";

export interface Person {
  id: string;
  name: string;
  email: string;
  isActive?: boolean;
}

type Settings = { timezone: string; workingDays: readonly number[]; allowancePolicy: string };

/**
 * A company in memory for the recount use case: its settings and holidays as they are now
 * (after the change), the requests with their stored per-year splits, the people, leave types
 * and allowance rows. `writes` lists every write in order; `asked` the questions that matter
 * for scope (which requests were locked, and which holiday window was read).
 */
export function createRecountWorld(options: {
  people: Person[];
  settings?: Settings | null;
  holidays?: string[];
  leaveTypes?: RecountLeaveType[];
  allowances?: Omit<StoredAllowance, "id" | "carriedOverDays" | "adjustmentDays">[];
  defaults?: AllowanceDefaults;
}) {
  const settings = options.settings === undefined ? { timezone: "UTC", workingDays: [1, 2, 3, 4, 5], allowancePolicy: "annual_calendar_year" } : options.settings;
  const requests: StoredLeaveRequest[] = [];
  const splits = new Map<string, YearDays[]>();
  const people = new Map(options.people.map((p) => [p.id, p]));
  const allowances: StoredAllowance[] = (options.allowances ?? []).map((a, i) => ({ ...a, id: `a${i + 1}`, carriedOverDays: 0, adjustmentDays: 0 }));
  const writes: string[] = [];
  const recorded: { before: StoredLeaveRequest; after: StoredLeaveRequest; source: Actor["source"] }[] = [];
  const asked: { locked: (readonly string[] | { from: string })[]; holidayWindow: [string, string][] } = { locked: [], holidayWindow: [] };

  /** Stores a request as it was counted before the change, with its split. */
  function add(request: Omit<StoredLeaveRequest, "decidedAt" | "decisionNote" | "companyId" | "days"> & { companyId?: string }, split: YearDays[]) {
    const days = split.reduce((sum, y) => sum + y.days, 0);
    requests.push({ companyId: "c1", decidedAt: null, decisionNote: null, ...request, days });
    splits.set(request.id, split);
  }

  const touches = (r: StoredLeaveRequest, on: readonly string[] | { from: string }) =>
    "from" in on ? r.endDate >= on.from : on.some((d) => r.startDate <= d && d <= r.endDate);

  const booked = (userIds: readonly string[], leaveTypeIds: readonly string[], years: readonly number[]): BookedRow[] => {
    const sums = new Map<string, BookedRow>();
    for (const r of requests) {
      if (!userIds.includes(r.userId) || !leaveTypeIds.includes(r.leaveTypeId) || (r.status !== "approved" && r.status !== "pending")) continue;
      for (const { year, days } of splits.get(r.id) ?? []) {
        if (!years.includes(year)) continue;
        const key = `${r.userId}|${r.leaveTypeId}|${year}`;
        const row = sums.get(key) ?? { userId: r.userId, leaveTypeId: r.leaveTypeId, year, approved: 0, pending: 0 };
        row[r.status] += days;
        sums.set(key, row);
      }
    }
    return [...sums.values()];
  };

  const ports = (actor: Actor): RecountPorts => ({
    companySettings: async () => settings ?? undefined,
    lockActiveRequests: async (on) => {
      asked.locked.push(on);
      return requests
        .filter((r) => r.companyId === actor.companyId && (r.status === "pending" || r.status === "approved") && touches(r, on))
        .sort((a, b) => (a.startDate === b.startDate ? (a.id < b.id ? -1 : 1) : a.startDate < b.startDate ? -1 : 1));
    },
    holidayDates: async (from, to) => {
      asked.holidayWindow.push([from, to]);
      return (options.holidays ?? []).filter((d) => from <= d && d <= to);
    },
    storedSplits: async (ids) => new Map(ids.flatMap((id) => (splits.has(id) ? [[id, splits.get(id)!] as const] : []))),
    leaveTypes: async () => options.leaveTypes ?? [],
    replaceSplit: async (id, split) => {
      writes.push(`split ${id}`);
      splits.set(id, [...split]);
    },
    setDays: async (id, days) => {
      writes.push(`days ${id}`);
      const i = requests.findIndex((r) => r.id === id);
      requests[i] = { ...requests[i]!, days };
      return requests[i]!;
    },
    recordRecount: async (before, after, source) => {
      writes.push(`record ${after.id}`);
      recorded.push({ before, after, source });
    },
    contacts: async (ids) => ids.flatMap((id) => (people.has(id) ? [{ ...people.get(id)!, isActive: people.get(id)!.isActive ?? true }] : [])),
    balanceRows: async ({ userIds, leaveTypeIds, allowanceYears, bookedYears }) => ({
      allowances: allowances.filter((a) => userIds.includes(a.userId) && leaveTypeIds.includes(a.leaveTypeId) && allowanceYears.includes(a.year)),
      booked: booked(userIds, leaveTypeIds, bookedYears),
      defaults: options.defaults ?? typeDefaults,
    }),
  });

  return { add, requests, splits, writes, recorded, asked, ports };
}
