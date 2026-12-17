import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { ProbeCard } from "./probe-card";

/**
 * Only for the taint journey (`tests/e2e/taint.spec.ts`), which starts the app with
 * `OOOHM_TAINT_PROBE=1`; everywhere else it is a 404. `?whole=1` hands the whole signed-in
 * user to a Client Component, which React must refuse; without it, one field goes through.
 */
export default async function TaintProbe({ searchParams }: { searchParams: Promise<{ whole?: string }> }) {
  if (process.env.OOOHM_TAINT_PROBE !== "1") notFound();
  const user = await requireUser();
  const { whole } = await searchParams;
  return whole ? <ProbeCard user={user} /> : <ProbeCard user={{ name: user.name }} />;
}
