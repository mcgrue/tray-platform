import { promises as fs } from "fs";
import { agentSource } from "../shared/agents";
import { CodexInstanceTarget } from "../shared/codex-instances";
import { AgentHub, AgentAction } from "./agent-hub";
import { AttentionError, AttentionService } from "./attention-service";
import { CodexInstanceService } from "./codex-instance-service";
import { createCodexRuntime } from "./codex-runtime";
import { validateCodexMessage } from "./codex-attachments";

export async function transferMessage(message: unknown) {
  validateCodexMessage(message);
  if (typeof message === "string") return message;
  return { text: message.text, uploads: await Promise.all(message.attachments.map(async file => ({
    id: file.id, name: file.name, mimeType: file.mimeType, base64: (await fs.readFile(file.path)).toString("base64"),
  }))) };
}

export function routeAgents(hub: AgentHub, attention: AttentionService, local: Awaited<ReturnType<typeof createCodexRuntime>>,
  inventory: Pick<CodexInstanceService, "list" | "refresh" | "onChanged">) {
  const list = () => {
    const snapshot = inventory.list(), peers = hub.list();
    return { ...snapshot, supported: snapshot.supported || !!peers.length, instances: [...snapshot.instances, ...peers] };
  };
  const instances = { list, async refresh() { await inventory.refresh(); return list(); },
    onChanged(callback: (snapshot: ReturnType<typeof list>) => void) {
      const update = () => callback(list()), a = inventory.onChanged(update), b = hub.onChanged(update);
      return () => { a(); b(); };
    } };
  const ops = local.operations, im = local.codexInstanceMessages;
  const remote = (source: string, id: string, action: AgentAction, extra: Record<string, unknown> = {}) => {
    const peer = agentSource(source);
    if (!peer || !attention.get(source, id)) throw new AttentionError("Agent item unavailable", 404);
    return hub.command(peer.agentId, action, { source: peer.source, id, ...extra });
  };
  const operations: typeof ops = {
    ...ops,
    questions: (s, id) => agentSource(s) ? remote(s, id, "questions") : ops.questions(s, id),
    answer: async (s, id, answers) => {
      if (!agentSource(s)) return ops.answer(s, id, answers);
      if (attention.get(s, id)?.state === "done") throw new AttentionError("Question is already done", 409);
      return remote(s, id, "answer", { answers });
    },
    message: async (s, id, message, options) => agentSource(s)
      ? remote(s, id, "message", { message: await transferMessage(message), options }) : ops.message(s, id, message, options),
    turnSettings: (s, id) => agentSource(s) ? remote(s, id, "settings") : ops.turnSettings(s, id),
    approval: (s, id) => {
      if (!agentSource(s)) return ops.approval!(s, id);
      const approval = attention.get(s, id)?.approval;
      if (!approval) throw new AttentionError("Approval unavailable", 404);
      return approval;
    },
    approve: (s, id, decision) => agentSource(s) ? remote(s, id, "approve", { decision }) : ops.approve!(s, id, decision),
  };
  const messages = {
    conversations: (target: CodexInstanceTarget) => target.agentId ? hub.command(target.agentId, "conversations", { target }) : im.conversations(target),
    turnSettings: (target: CodexInstanceTarget, conversationId: string) => target.agentId
      ? hub.command(target.agentId, "instanceSettings", { target, conversationId }) : im.turnSettings(target, conversationId),
    send: async (...[target, conversationId, message, options]: Parameters<typeof im.send>) => target.agentId
      ? hub.command(target.agentId, "instanceMessage", { target, conversationId, message: await transferMessage(message), options })
      : im.send(target, conversationId, message, options),
  };
  return { instances, operations, messages };
}
