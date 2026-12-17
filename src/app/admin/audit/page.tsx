import type { Metadata } from "next";
import { z } from "zod";
import { AUDIT_PAGE_SIZE, AUDIT_SEARCH_MAX_LENGTH, getAuditLog } from "@/modules/audit";
import { readParam } from "@/app/_lib/calendar-input";
import { AuditView } from "./audit-view";
import { requireAdminPage } from "@/app/_lib/page-context";
import { readPageParams } from "@/app/_lib/paging";

export const metadata: Metadata = { title: "Audit log · Admin · OOOhm" };

const param = z.string().max(200).optional().catch(undefined);
/** The search, cut to what the box holds (the service cuts it too), so box and results agree. */
const searchParam = z
  .string()
  .transform((s) => s.slice(0, AUDIT_SEARCH_MAX_LENGTH))
  .optional()
  .catch(undefined);
const sizeParam = z.string().regex(/^\d{1,3}$/);

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { actor, ctx, nav } = await requireAdminPage();
  const params = await searchParams;
  const { cursor, number } = readPageParams(params);
  const log = await getAuditLog(ctx, actor, {
    query: searchParam.parse(params.q),
    action: param.parse(params.action),
    actorId: param.parse(params.actor),
    subjectUserId: param.parse(params.person),
    from: param.parse(params.from),
    to: param.parse(params.to),
    oldestFirst: params.order === "oldest",
    size: Number(readParam(sizeParam, params.size) ?? AUDIT_PAGE_SIZE),
    page: cursor,
  });
  return <AuditView log={log} nav={nav} number={number} />;
}
