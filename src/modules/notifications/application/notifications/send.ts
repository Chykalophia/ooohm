import "server-only";
import { log } from "@/lib/log";
import type { ServiceContext } from "@/server/context";
import { emailAccentFor } from "@/modules/notifications/application/notifications/accent";
import { NOTIFICATION_TYPES, type Notification } from "@/modules/notifications/application/notifications/catalog";
import { emailCopyFor } from "@/modules/notifications/application/notifications/copy";
import type { NotificationType } from "@/modules/notifications/application/notifications/types";

/**
 * Queues `notifications` (all from one change in `companyId`) to send through
 * `ctx.mailer`, through `defer`. Call it only once the change has committed
 * (`commitThenNotify` does), so a rolled-back change never emails anyone.
 *
 * Every email takes the company's accent and its own words for that email (Admin →
 * Emails), each read once for all of them. Each one is built
 * and sent on its own: a failure is logged as its type's `failureEvent` with its log
 * fields (never the address), and the rest still go out. Nothing here throws to the
 * caller, so a mail outage never fails the change.
 */
export function sendAfterCommit(ctx: ServiceContext, companyId: string, notifications: readonly Notification[]): void {
  if (notifications.length === 0) return;
  const accentOf = emailAccentFor(ctx, companyId);
  const copyOf = emailCopyFor(ctx, companyId);
  ctx.defer(async () => {
    for (const notification of notifications) {
      const type = NOTIFICATION_TYPES[notification.type] as NotificationType<unknown>;
      try {
        const env = {
          to: notification.to,
          accent: await accentOf(),
          copy: await copyOf(notification.type),
          issueSignInLink: ctx.issueSignInLink,
        };
        await ctx.mailer({ to: notification.to, ...(await type.build(notification.data, env)) });
      } catch (err) {
        log.error({ ...type.logFields(notification.data), err }, type.failureEvent);
      }
    }
  });
}
