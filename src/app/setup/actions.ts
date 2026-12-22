"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { serviceContext } from "@/server/runtime";
import { runFirstInstall } from "@/modules/jobs";
import type { AppError } from "@/shared/lib/result";
import type { FormState } from "@/components/forms/form-state";
import { formFields } from "@/app/_lib/form-fields";

const setupSchema = z.object({
  token: formFields.text(512),
  companyName: formFields.text(200),
  timezone: formFields.text(100),
  adminName: formFields.text(200),
  adminEmail: formFields.text(320),
});

/** The setup form's own names for the fields a domain check blames (people's rules say `email`, `name`). */
const FORM_FIELD: Record<string, string> = { email: "adminEmail", name: "adminName" };

const FAILED: FormState = { status: "error", message: "Something went wrong, and nothing was saved. Try again." };

/** The form field an `invalid_input` refusal names, if it names one. */
function blamedField(error: AppError): string[] | undefined {
  if (!error.details || !("field" in error.details)) return undefined;
  const field = error.details.field;
  return [FORM_FIELD[field] ?? field];
}

/** What the form shows for a refused install. Naming the field marks it invalid and moves focus there, as every other form does. */
function refused(error: AppError): FormState {
  if (error.code === "forbidden") return { status: "error", message: "That setup token isn't right.", fields: ["token"] };
  if (error.code === "not_found") return { status: "error", message: "OOOhm is already set up. Sign in instead." };
  if (error.code === "invalid_input") return { status: "error", message: error.message, fields: blamedField(error) };
  log.error({ err: error }, "first_install_failed");
  return FAILED;
}

/**
 * Sets up a brand-new install (no session: the setup token is the credential, checked
 * by the service), then sends the new admin to sign in with their email.
 */
export async function runSetupAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = setupSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: "Fill in every field." };
  let email: string;
  try {
    const result = await runFirstInstall(serviceContext(), parsed.data, env.SETUP_TOKEN);
    if (!result.ok) return refused(result.error);
    ({ email } = result.value);
  } catch (err) {
    log.error({ err }, "first_install_failed");
    return FAILED;
  }
  redirect(`/sign-in?${new URLSearchParams({ setup: "done", email })}`);
}
