import "./setup";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InlineAction } from "@/components/forms/inline-action";
import type { FormState } from "@/components/forms/form-state";

const ok = (message: string): FormState => ({ status: "success", message, id: "1" });

describe("InlineAction with a confirmation", () => {
  test("the first click asks; Keep it backs out without sending", async () => {
    let sent = 0;
    render(
      <InlineAction action={async () => (sent++, ok("Done."))} fields={{ id: "a" }} label="Delete" pendingLabel="Deleting…" confirm="Delete it?" confirmLabel="Yes, delete" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    assert.ok(screen.getByText("Delete it?"));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    assert.equal(screen.queryByText("Delete it?"), null);
    assert.equal(sent, 0);
  });

  test("Yes sends the action with the fields and shows the result", async () => {
    const seen: Record<string, string> = {};
    render(
      <InlineAction
        action={async (_prev, formData) => {
          for (const [k, v] of formData) seen[k] = String(v);
          return ok("Deleted.");
        }}
        fields={{ id: "abc" }}
        label="Delete"
        pendingLabel="Deleting…"
        confirm="Delete it?"
        confirmLabel="Yes, delete"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Deleted.")));
    assert.equal(seen.id, "abc");
  });
});
