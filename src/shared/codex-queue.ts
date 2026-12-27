import type { CodexInstanceTarget } from "./codex-instances";

export type FollowUpTarget = { sessionId: string } & (
  { kind: "inbox"; id: string; updatedAt: number } | { kind: "instance"; instance: CodexInstanceTarget }
);
export type FollowUpRequest =
  | { action: "route"; target: FollowUpTarget }
  | { action: "enqueue"; target: FollowUpTarget; requestId: string; text: string }
  | { action: "receipt"; requestId: string };

export type FollowUpResult =
  | { state: "direct" | "available" }
  | { state: "rejected"; reason: string }
  | { state: "queued" | "unknown"; requestId: string }
  | { state: "confirmed"; requestId: string; sessionId: string; turnId: string };

export interface CodexQueueBridge {
  codexFollowUp?(request: FollowUpRequest): Promise<FollowUpResult>;
}
