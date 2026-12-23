"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { z } from "zod";
import { importPeople, PEOPLE_IMPORT_HOURLY_LIMIT, previewPeopleImport } from "@/modules/people";
import { adminStateAction } from "@/app/admin/admin-action";
import { formFields } from "@/app/_lib/form-fields";
import { type AppError, map, ok, type ServiceResult } from "@/shared/lib/result";
import { type ImportState, importedMessage, previewRows } from "./import-state";

/** Largest file accepted: far more than the row limit needs, well inside a server action's body limit. */
const MAX_FILE_BYTES = 512 * 1024;

const importSchema = z.object({
  intent: z.enum(["check", "import"]),
  file: z.instanceof(File).optional(),
  csv: z.string().max(MAX_FILE_BYTES).optional(),
  fileName: formFields.text(300).optional(),
  sendInvites: formFields.checkbox,
});

const RATE_LIMITED = `That's more than ${PEOPLE_IMPORT_HOURLY_LIMIT} people imported in an hour. Try again later.`;

/** The words for a refused check or import. `invalid_input` carries its own, written for the file. */
function refusalOf(err: AppError): string | null {
  if (err.code === "invalid_input") return err.message || "That file can't be imported.";
  if (err.code === "rate_limited") return RATE_LIMITED;
  if (err.code === "forbidden") return "Only admins can import people.";
  if (err.code === "already_exists") return "Someone in the file was just added another way. Check the file again.";
  return null;
}

/**
 * Import page. `check` reads the uploaded file and returns what importing it would do,
 * writing nothing; `import` imports the checked file (sent back as text), planning it
 * again first. A refused import comes back as a fresh check that says why.
 */
export async function peopleImportAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  return adminStateAction(
    "people_import",
    formData,
    importSchema,
    async (ctx, actor, input): Promise<ServiceResult<ImportState>> => {
      let csv = input.csv ?? "";
      let fileName = input.fileName ?? "";
      if (input.intent === "check") {
        if (!input.file || input.file.size === 0) return ok({ status: "error", message: "Choose a CSV file first.", fields: ["file"] });
        if (input.file.size > MAX_FILE_BYTES) return ok({ status: "error", message: "That file is too big for one import. Split it into smaller files.", fields: ["file"] });
        csv = await input.file.text();
        fileName = input.file.name.slice(0, 300);
      }

      const check = async (problem?: string): Promise<ServiceResult<ImportState>> =>
        map(await previewPeopleImport(ctx, actor, csv), (plan) => ({
          status: "preview",
          id: randomUUID(),
          csv,
          fileName,
          adds: plan.adds,
          skips: plan.skips,
          errors: plan.errors,
          newDepartments: plan.newDepartments,
          ignoredColumns: plan.ignoredColumns,
          rows: previewRows(plan),
          ...(problem ? { problem } : {}),
        }));

      if (input.intent === "check") {
        const checked = await check();
        if (checked.ok) return checked;
        const message = refusalOf(checked.error);
        return message === null ? checked : ok({ status: "error", message, fields: ["file"] });
      }
      const imported = await importPeople(ctx, actor, { csv, sendInvites: input.sendInvites });
      if (imported.ok) {
        // The page keeps showing the outcome; this only drops cached copies of other
        // pages (People), so going back shows the new people.
        refresh();
        return ok({ status: "imported", id: randomUUID(), message: importedMessage(imported.value, input.sendInvites) });
      }
      const message = refusalOf(imported.error);
      if (message === null) return imported;
      // A refused import comes back as a fresh check that says why.
      const rechecked = await check(message);
      return rechecked.ok ? rechecked : ok({ status: "error", message });
    },
  );
}
