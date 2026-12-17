import { CodexInstanceTarget } from "../shared/codex-instances";

export type DeliveryTarget =
  | { kind: "attention"; source: string; id: string; action: "messages" | "answers" | "approvals" }
  | { kind: "instance"; instance: CodexInstanceTarget };

export interface PendingDelivery {
  route: string;
  requestId: string;
  target?: DeliveryTarget;
  busy: boolean;
}

// The route and request ID are also the format stored by older phone clients.
export function deliveryTarget(route: string): DeliveryTarget | undefined {
  const attention = /^\/api\/attention\/([^/]+)\/([^/]+)\/(messages|answers|approvals)$/.exec(route);
  const instance = /^\/api\/codex-instances\/(?:agent\/([a-z0-9-]+)\/)?([1-9]\d*)\/([^/]+)\/messages$/.exec(route);
  try {
    if (attention) return { kind: "attention", source: decodeURIComponent(attention[1]), id: decodeURIComponent(attention[2]),
      action: attention[3] as "messages" | "answers" | "approvals" };
    if (instance) return { kind: "instance", instance: { ...(instance[1] ? { agentId: instance[1] } : {}),
      codexPid: Number(instance[2]), codexStartedAt: decodeURIComponent(instance[3]) } };
  } catch { /* An unreadable stored route can still be dismissed. */ }
}
