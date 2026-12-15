import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { LeaveRequestRepository, NewStoredLeaveRequest } from "@/modules/leave/ports";

/** Who and what a repository under test may refer to (a real database needs them to exist). */
export interface ContractWorld {
  repo: LeaveRequestRepository;
  companyId: string;
  otherCompanyId: string;
  userId: string;
  otherUserId: string;
  approverId: string;
  otherApproverId: string;
  leaveTypeId: string;
}

/**
 * Behaviour every `LeaveRequestRepository` has. Run against the in-memory fake (unit) and
 * the Drizzle implementation (integration), so the fake cannot drift from the real thing.
 * `make` returns a fresh world for each test.
 */
export function leaveRequestRepositoryContract(name: string, make: () => Promise<ContractWorld>, options: { skip?: string | false } = {}) {
  describe(`${name}: the leave request repository contract`, { skip: options.skip ?? false }, () => {
    const input = (w: ContractWorld, over: Partial<NewStoredLeaveRequest> = {}): NewStoredLeaveRequest => ({
      companyId: w.companyId,
      userId: w.userId,
      leaveTypeId: w.leaveTypeId,
      startDate: "2026-03-09",
      endDate: "2026-03-10",
      dayPortion: "full",
      days: 2,
      note: null,
      status: "pending",
      approverId: w.approverId,
      ...over,
    });

    test("an inserted request can be found in its company, and is invisible to another", async () => {
      const w = await make();
      const saved = await w.repo.insert(input(w, { note: "Ski trip" }));
      assert.deepEqual(await w.repo.find(w.companyId, saved.id), saved);
      assert.equal(saved.note, "Ski trip");
      assert.equal(saved.status, "pending");
      assert.equal(saved.decidedAt, null);
      assert.equal(await w.repo.find(w.otherCompanyId, saved.id), undefined);
    });

    test("active requests are those pending or approved that touch the dates, ends included, for that person only", async () => {
      const w = await make();
      const pending = await w.repo.insert(input(w));
      const approved = await w.repo.insert(input(w, { startDate: "2026-03-20", endDate: "2026-03-20", days: 1, status: "approved", approverId: null }));
      await w.repo.insert(input(w, { startDate: "2026-03-11", endDate: "2026-03-11", days: 1, status: "cancelled" }));
      await w.repo.insert(input(w, { startDate: "2026-03-12", endDate: "2026-03-12", days: 1, status: "rejected" }));
      await w.repo.insert(input(w, { userId: w.otherUserId }));

      const ids = async (from: string, to: string) => (await w.repo.findActiveOverlapping(w.userId, from, to)).map((r) => r.id).sort();
      assert.deepEqual(await ids("2026-03-01", "2026-03-31"), [pending.id, approved.id].sort());
      assert.deepEqual(await ids("2026-03-10", "2026-03-10"), [pending.id], "the last day counts");
      assert.deepEqual(await ids("2026-03-09", "2026-03-09"), [pending.id], "the first day counts");
      assert.deepEqual(await ids("2026-03-11", "2026-03-19"), [], "cancelled and rejected requests hold no time");
      assert.deepEqual(await ids("2026-04-01", "2026-04-30"), []);
    });

    test("recent requests are counted in any status, for that person only", async () => {
      const w = await make();
      await w.repo.insert(input(w));
      await w.repo.insert(input(w, { status: "cancelled" }));
      await w.repo.insert(input(w, { userId: w.otherUserId }));
      assert.equal(await w.repo.countRecentByRequester(w.userId, 10), 2);
      assert.equal(await w.repo.countRecentByRequester(w.otherUserId, 10), 1);
    });

    test("a status change applies only while the request is still in the status it was read in", async () => {
      const w = await make();
      const saved = await w.repo.insert(input(w));
      const decidedAt = new Date("2026-03-01T10:00:00Z");

      assert.equal(await w.repo.updateStatusIfCurrent({ companyId: w.companyId, id: saved.id, from: "approved" }, { status: "cancelled" }), undefined, "wrong from-status");
      assert.equal(await w.repo.updateStatusIfCurrent({ companyId: w.otherCompanyId, id: saved.id, from: "pending" }, { status: "approved" }), undefined, "other company");
      assert.equal(
        await w.repo.updateStatusIfCurrent({ companyId: w.companyId, id: saved.id, from: "pending", approverId: w.otherApproverId }, { status: "approved" }),
        undefined,
        "no longer assigned to that approver",
      );

      const approved = await w.repo.updateStatusIfCurrent(
        { companyId: w.companyId, id: saved.id, from: "pending", approverId: w.approverId },
        { status: "approved", decidedAt, decisionNote: "Enjoy" },
      );
      assert.equal(approved?.status, "approved");
      assert.equal(approved?.decisionNote, "Enjoy");
      assert.equal(approved?.decidedAt?.getTime(), decidedAt.getTime());

      assert.equal(await w.repo.updateStatusIfCurrent({ companyId: w.companyId, id: saved.id, from: "pending" }, { status: "rejected" }), undefined, "the second decision loses");
      assert.equal((await w.repo.find(w.companyId, saved.id))?.status, "approved");
    });
  });
}
