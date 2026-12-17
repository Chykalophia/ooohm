# reports (Tier 2)

The leave report for admins and managers: read-only.

**Public API (`index.ts`):** `getLeaveReport`, `exportLeaveReport`, `readReportQuery`, `searchParamsRecord`,
`LeaveReportView`, the pure report functions and types of `domain/reports.ts` (`canViewReports`, `buildLeaveReport`, `reportCsv`, …).

Layers: `domain/reports.ts` (rules), `application/queries/get-leave-report.ts` (the use case), `application/schemas.ts`
(query-string parsing), `infrastructure/drizzle-reports.repository.ts` (Drizzle queries), `ui/` (the screen and its presenter).
