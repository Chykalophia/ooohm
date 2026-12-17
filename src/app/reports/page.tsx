import type { Metadata } from "next";
import { NoCompany } from "@/components/layout/no-company";
import { orNotFound, requireMemberPage } from "@/app/_lib/page-context";
import { getLeaveReport, LeaveReportView, readReportQuery } from "@/modules/reports";

export const metadata: Metadata = { title: "Reports · OOOhm" };

/**
 * Reports: how much time off the company (admins) or a manager's team took in a year,
 * by month against the year before, over the last five years, by leave type, department
 * and person, with a CSV of the people table. Employees get a 404, as the service does.
 */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const page = await requireMemberPage();
  if (!page.actor) return <NoCompany nav={page.nav} current="reports" />;
  const data = await orNotFound(getLeaveReport(page.ctx, page.actor, readReportQuery(await searchParams)));
  return <LeaveReportView nav={page.nav} year={data.nav} departments={data.departments} department={data.department} scope={data.scope} report={data.report} />;
}
