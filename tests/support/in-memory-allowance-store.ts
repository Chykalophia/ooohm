import type { AllowanceStore, StoredAllowance } from "@/modules/balances/ports";

/** The allowance port in memory: same semantics as the Drizzle one (see the contract). */
export function createInMemoryAllowanceStore(): AllowanceStore & { all(): readonly StoredAllowance[] } {
  const rows: StoredAllowance[] = [];
  let counter = 0;
  const same = (a: { userId: string; leaveTypeId: string; year: number }, b: { userId: string; leaveTypeId: string; year: number }) =>
    a.userId === b.userId && a.leaveTypeId === b.leaveTypeId && a.year === b.year;

  return {
    all: () => [...rows],
    async insertMissing(input) {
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
      return rows.find((r) => same(r, where));
    },
    async list({ userIds, years, leaveTypeIds }) {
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
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) throw new Error(`no allowance ${id}`);
      rows[i] = { ...rows[i]!, carriedOverDays };
      return rows[i]!;
    },
    async writeOverride(values) {
      const i = rows.findIndex((r) => same(r, values));
      if (i >= 0) {
        rows[i] = { ...rows[i]!, days: values.days, adjustmentDays: values.adjustmentDays };
        return rows[i]!;
      }
      const [created] = await this.insertMissing([{ ...values }]);
      return created!;
    },
  };
}
