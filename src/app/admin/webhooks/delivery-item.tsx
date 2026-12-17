import { MAX_DELIVERY_ATTEMPTS } from "@/modules/integrations/domain";
import { formatCount } from "@/lib/format";
import { InlineAction } from "@/components/forms/inline-action";
import { Item } from "@/components/ui/card";
import { DeliveryStatusText } from "@/app/admin/webhooks/delivery-status";
import { redeliverAction } from "@/app/admin/webhooks/delivery-actions";

type Delivery = { id: string; eventType: string; status: "pending" | "cancelled" | "delivered" | "failed"; attempts: number; lastError: string | null; lastStatusCode: number | null; lastLatencyMs: number | null; createdAt: Date; nextAttemptAt: Date };

/** One delivery in the endpoint's list: what was sent, how it went, and a way to send it again. */
export function DeliveryItem({ delivery: d, endpoint, at }: { delivery: Delivery; endpoint: { id: string; enabled: boolean }; at: (date: Date) => string }) {
  const retrying = d.status === "pending" && d.attempts > 0 && d.lastError !== null;
  const result =
    d.lastStatusCode !== null
      ? `HTTP ${d.lastStatusCode}${d.lastLatencyMs !== null ? ` in ${d.lastLatencyMs} ms` : ""}`
      : d.lastError;
  return (
    <Item key={d.id} className="space-y-1.5 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <code className="font-mono">{d.eventType}</code>
        <DeliveryStatusText status={d.status} retrying={retrying} />
      </div>
      <p className="text-muted">
        {at(d.createdAt)}
        {d.attempts > 0 && ` · ${formatCount(d.attempts, "attempt", "attempts")} of ${MAX_DELIVERY_ATTEMPTS}`}
        {result && ` · ${result}`}
        {d.status === "pending" && d.attempts > 0 && d.lastError !== null && ` · next try ${at(d.nextAttemptAt)}`}
      </p>
      {d.status !== "pending" && d.status !== "cancelled" && endpoint.enabled && (
        <InlineAction
          action={redeliverAction}
          fields={{ endpointId: endpoint.id, deliveryId: d.id }}
          label="Send again"
          ariaLabel={`Send ${d.eventType} again`}
          pendingLabel="Queuing…"
        />
      )}
    </Item>
  );
}
