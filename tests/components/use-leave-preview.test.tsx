import "./setup";
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { renderHook, waitFor } from "@testing-library/react";
import { useLeavePreview } from "@/modules/leave/ui";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const draft = { leaveTypeId: "t1", startDate: "2026-03-02", endDate: "2026-03-03", dayPortion: "full" as const };

describe("useLeavePreview", () => {
  test("says nothing until the draft has a type and a start date", () => {
    let called = 0;
    globalThis.fetch = (async () => (called++, new Response("{}"))) as typeof fetch;
    const { result } = renderHook(() => useLeavePreview({ ...draft, leaveTypeId: "" }));
    assert.deepEqual(result.current, { message: "", ok: true, current: true });
    assert.equal(called, 0);
  });

  test("asks the server once the draft is complete and shows its sentence", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ ok: true, message: "This request takes 2 days." }));
    }) as typeof fetch;
    const { result } = renderHook(() => useLeavePreview(draft, "someone"));
    await waitFor(() => assert.equal(result.current.message, "This request takes 2 days."));
    assert.equal(result.current.current, true);
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /\/api\/leave-preview\?.*for=someone/);
  });

  test("a failed fetch reads as unavailable, not as a crash", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    const { result } = renderHook(() => useLeavePreview(draft));
    await waitFor(() => assert.equal(result.current.ok, false));
    assert.match(result.current.message, /isn't available/);
  });
});
