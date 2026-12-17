import type { ApprovalContextReader } from "@/modules/approvals/ports";
import type { RoutingRequester } from "@/modules/leave/ports";

/** One person in a routing scenario. Earlier in the list means longer-standing (older `createdAt`). */
export interface ScenarioPerson {
  key: string;
  role?: "employee" | "manager" | "admin";
  active?: boolean;
  canSelfApprove?: boolean;
  managerKey?: string;
  departmentKey?: string;
}

export interface Scenario {
  people: ScenarioPerson[];
  /** Departments by key, with their manager's key when they have one. */
  departments?: { key: string; managerKey?: string }[];
}

/** A scenario made real: a reader, and the ids and requester shapes of its people by key. */
export interface ApprovalWorld {
  reader: ApprovalContextReader;
  idOf(key: string): string;
  requester(key: string): RoutingRequester;
}

/**
 * The context reader in memory, with the semantics the Drizzle one has: the manager and the
 * department's manager are looked up in the company whether or not they are active (the rule
 * ignores inactive ones) and never the requester themself; the admins are the active ones,
 * longest-standing first. Passes the same contract, so it cannot drift from the real reader.
 */
export function createInMemoryApprovalWorld(scenario: Scenario): ApprovalWorld {
  const ids = new Map(scenario.people.map((p, i) => [p.key, `person-${String(i + 1).padStart(3, "0")}`]));
  const idOf = (key: string) => {
    const id = ids.get(key);
    if (!id) throw new Error(`no person "${key}" in the scenario`);
    return id;
  };
  const departmentIds = new Map((scenario.departments ?? []).map((d, i) => [d.key, `dept-${i + 1}`]));
  const candidate = (key: string | undefined, requesterKey: string) => {
    if (!key || key === requesterKey) return null;
    const index = scenario.people.findIndex((p) => p.key === key);
    const person = scenario.people[index];
    return person ? { id: idOf(key), isActive: person.active ?? true, createdAt: new Date(2026, 0, 1, 0, 0, index) } : null;
  };

  return {
    idOf,
    requester(key) {
      const person = scenario.people.find((p) => p.key === key);
      if (!person) throw new Error(`no person "${key}" in the scenario`);
      return {
        id: idOf(key),
        role: person.role ?? "employee",
        canSelfApprove: person.canSelfApprove ?? false,
        managerId: person.managerKey ? idOf(person.managerKey) : null,
        departmentId: person.departmentKey ? (departmentIds.get(person.departmentKey) ?? null) : null,
      };
    },
    reader: {
      async load(requester) {
        const key = [...ids].find(([, id]) => id === requester.id)?.[0] ?? "";
        const own = scenario.people.find((p) => p.key === key);
        const department = scenario.departments?.find((d) => departmentIds.get(d.key) === requester.departmentId);
        return {
          requester,
          manager: candidate(own?.managerKey, key),
          departmentManager: candidate(department?.managerKey, key),
          admins: scenario.people
            .map((p, index) => ({ p, index }))
            .filter(({ p }) => (p.role ?? "employee") === "admin" && (p.active ?? true))
            .map(({ p, index }) => ({ id: idOf(p.key), isActive: true, createdAt: new Date(2026, 0, 1, 0, 0, index) })),
        };
      },
    },
  };
}
