import { formatDays, formatInstantDate, formatLeaveDates } from "@/lib/format";
import { getApprovalTriage } from "@/modules/approvals";
import { StatusBadge } from "@/components/leave/status-badge";
import { ColorLabel } from "@/components/ui/color-label";
import { cx, surface } from "@/components/ui/styles";

export type Decision = Awaited<ReturnType<typeof getApprovalTriage>>["settled"][number];

/** What the person approved or declined in the last `days` days, newest first, each with its status now. */
export function Settled({
  decisions,
  days,
  timeZone,
  firstPage,
}: {
  decisions: readonly Decision[];
  days: number;
  timeZone: string;
  firstPage: boolean;
}) {
  if (decisions.length === 0) {
    return (
      <p className="text-muted">{firstPage ? `You haven’t decided anything in the last ${days} days.` : "Nothing more on this page."}</p>
    );
  }
  return (
    <>
      <p className="text-sm text-muted">What you decided in the last {days} days, newest first.</p>
      <ul className={cx("divide-y divide-border", surface)}>
        {decisions.map((d) => (
          <li key={d.auditId} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <p className="font-medium break-words">{d.requesterName || d.requesterEmail}</p>
              <ColorLabel color={d.leaveTypeColor}>{formatLeaveDates(d.startDate, d.endDate, d.dayPortion)}</ColorLabel>
              <p className="text-sm text-muted">
                {d.leaveTypeName} · {formatDays(d.days)} · {d.decision === "approved" ? "Approved" : "Declined"} by you on{" "}
                {formatInstantDate(d.decidedAt, timeZone)}
              </p>
              {d.decisionNote && (
                <p className="text-sm break-words">
                  <span className="text-muted">Your note: </span>
                  {d.decisionNote}
                </p>
              )}
            </div>
            <div className="shrink-0">
              <StatusBadge status={d.status} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
