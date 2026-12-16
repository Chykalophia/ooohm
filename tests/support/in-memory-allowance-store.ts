import { type AllowanceRule, defaultAllowanceFor } from "@/modules/balances/domain/allowance-rules";
import type { AllowanceStore, BookedAllowanceDays, StoredAllowance } from "@/modules/balances/ports";
import type { YearDays } from "@/modules/leave/domain";

export interface MemberSeed {
  id: string;
  companyId: string;
  isActive?: boolean;
  departmentId?: string | null;
  levelId?: string | null;
}

export interface BookingSeed {
  userId: string;
  leaveTypeId: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  split: YearDays[];
}

/** What the fake holds besides allowance rows, and the log of what it was asked, in order. */
export interface InMemoryAllowanceExtras {
  all(): readonly StoredAllowance[];
  addMember(member: MemberSeed): void;
  addRule(rule: AllowanceRule & { companyId: string }): void;
  book(booking: BookingSeed): void;
  /** Every port method called, in order (`all` and the seeding helpers aside). */
  readonly calls: string[];
}

/** The allowance port in memory: same semantics as the Drizzle one (see the contract). */
export function createInMemoryAllowanceStore(): AllowanceStore & InMemoryAllowanceExtras {
  const rows: StoredAllowance[] = [];
  const members: Required<MemberSeed>[] = [];
  const rules: (AllowanceRule & { companyId: string })[] = [];
  const bookings: BookingSeed[] = [];
  const calls: string[] = [];
  let counter = 0;
  const same = (a: { userId: string; leaveTypeId: string; year: number }, b: { userId: string; leaveTypeId: string; year: number }) =>
    a.userId === b.userId && a.leaveTypeId === b.leaveTypeId && a.year === b.year;

  return {
    all: () => [...rows],
    addMember: (m) => void members.push({ isActive: true, departmentId: null, levelId: null, ...m }),
    addRule: (r) => void rules.push(r),
    book: (b) => void bookings.push(b),
    calls,
    async insertMissing(input) {
      calls.push("insertMissing");
      const created: StoredAllowance[] = [];
      for (const r of input) {
        if (rows.some((x) => same(x, r))) continue;
        const row: StoredAllowance = {
          id: `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
          userId: r.userId,
          leaveTypeId: r.leaveTypeId,
          year: r.year,
          days: r.days,
          carriedOverDays: r.carriedOverDays ?? 0,
          adjustmentDays: r.adjustmentDays ?? 0,
        };
        rows.push(row);
        created.push(row);
      }
      return created;
    },
    async find(where) {
      calls.push("find");
      return rows.find((r) => same(r, where));
    },
    async list({ userIds, years, leaveTypeIds }) {
      calls.push("list");
      if (userIds.length === 0 || years.length === 0 || leaveTypeIds?.length === 0) return [];
      const firstYear = Math.min(...years);
      return rows.filter((r) => {
        if (!userIds.includes(r.userId) || (leaveTypeIds && !leaveTypeIds.includes(r.leaveTypeId))) return false;
        if (years.includes(r.year)) return true;
        const latestEarlier = Math.max(...rows.filter((x) => x.userId === r.userId && x.leaveTypeId === r.leaveTypeId && x.year < firstYear).map((x) => x.year), -Infinity);
        return r.year === latestEarlier;
      });
    },
    async setCarriedOverDays(id, carriedOverDays) {
      calls.push("setCarriedOverDays");
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) throw new Error(`no allowance ${id}`);
      rows[i] = { ...rows[i]!, carriedOverDays };
      return rows[i]!;
    },
    async writeOverride(values) {
      calls.push("writeOverride");
      const i = rows.findIndex((r) => same(r, values));
      if (i >= 0) {
        rows[i] = { ...rows[i]!, days: values.days, adjustmentDays: values.adjustmentDays };
        return rows[i]!;
      }
      const [created] = await this.insertMissing([{ ...values }]);
      return created!;
    },
    async lockMember(companyId, userId) {
      calls.push("lockMember");
      const member = members.find((m) => m.id === userId && m.companyId === companyId);
      return member ? { id: member.id, isActive: member.isActive } : undefined;
    },
    async allowanceDefaults(companyId, userIds) {
      calls.push("allowanceDefaults");
      const own = rules.filter((r) => r.companyId === companyId);
      const placed = new Map(members.filter((m) => m.companyId === companyId && userIds.includes(m.id)).map((m) => [m.id, m]));
      const nowhere = { departmentId: null, levelId: null };
      return (userId, leaveType) => defaultAllowanceFor(leaveType, placed.get(userId) ?? nowhere, own);
    },
    async bookedDays({ userIds, years, leaveTypeIds }) {
      calls.push("bookedDays");
      const sums = new Map<string, BookedAllowanceDays>();
      for (const b of bookings) {
        if (!userIds.includes(b.userId) || (leaveTypeIds && !leaveTypeIds.includes(b.leaveTypeId))) continue;
        if (b.status !== "approved" && b.status !== "pending") continue;
        for (const { year, days } of b.split) {
          if (!years.includes(year)) continue;
          const key = `${b.userId}|${b.leaveTypeId}|${year}`;
          const was = sums.get(key) ?? { userId: b.userId, leaveTypeId: b.leaveTypeId, year, approved: 0, pending: 0 };
          sums.set(key, { ...was, [b.status]: was[b.status] + days });
        }
      }
      return [...sums.values()];
    },
  };
}
