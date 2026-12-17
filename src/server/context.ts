import "server-only";
import type { Database } from "@/db/types";
import type { TargetPolicy } from "@/modules/integrations/domain";
import type { SecretBox } from "@/lib/integration-crypto";
import type { AdapterRegistry } from "@/modules/integrations/adapter";
import type { IdGenerator } from "@/shared/kernel/id-generator";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one email. May throw; callers that must not fail wrap it (see `notify`). */
export type Mailer = (message: MailMessage) => Promise<void>;

/**
 * The infrastructure a service call runs against, injected so services stay free of
 * Next.js and of the app's environment. The app builds one per request in
 * `@/server/runtime`; integration tests build their own against a throwaway database.
 */
export interface ServiceContext {
  db: Database;
  /**
   * Row-level security is on (`DATABASE_RLS=on`): reads then run through `withCompany`
   * in a transaction that names their company, since an unscoped one sees nothing.
   * Absent or false: they run as plain queries on `db`.
   */
  tenantIsolation?: boolean;
  /**
   * A handle whose role may change `audit_log` rows (`DATABASE_ERASURE_URL`), used only
   * by the erasure of a person's data. Absent: `db` does it (one role, or embedded).
   */
  erasureDb?: Database;
  /** Generates unique record and event IDs; injectable for deterministic tests. */
  ids: IdGenerator;
  mailer: Mailer;
  /**
   * Schedules work to run after the current transaction has committed and, in the
   * app, after the response is sent (`after()` from `next/server`). Tasks must not
   * throw.
   */
  defer: (task: () => Promise<void>) => void;
  /** Public base URL for links in emails, without a trailing slash. */
  appUrl: string;
  /**
   * Signs links in emails that act without a session (approve from the email). Absent
   * in processes that send no email: their emails carry no such links, and a link
   * cannot be checked there.
   */
  linkKey?: string;
  /** Current instant; injectable so tests can pin `decided_at`. */
  now: () => Date;
  /**
   * Creates a one-time sign-in link for an existing account, without sending it, so a
   * service can put it in its own email (an invite). In the app this is Better Auth's
   * magic-link flow, so the link expires and is consumed exactly like one the person
   * asked for. Call it only after commit (the account must exist); it may throw.
   */
  issueSignInLink: (email: string) => Promise<string>;
  /**
   * Seals and opens webhook signing secrets (AES-256-GCM under `WEBHOOK_ENCRYPTION_KEY`).
   * Processes without the key get a box that refuses, so a misconfiguration fails loudly.
   */
  secrets: SecretBox;
  /** What webhook URLs may point at (`WEBHOOK_ALLOW_INSECURE`, `WEBHOOK_ALLOW_PRIVATE`). */
  webhookTargets: TargetPolicy;
  /** Registered integration adapters; empty in v1. */
  adapters: AdapterRegistry;
  /**
   * Runs the background work a committed change queued (fanning its events out to
   * webhooks and adapters, and sending them). Set only where nothing else would do it
   * soon: in the app's `inline` background mode. The services' after-commit seam calls it
   * through `defer`, only after a transaction that wrote outbox events. Never throws.
   */
  wake?: (() => Promise<void>) | undefined;
}
