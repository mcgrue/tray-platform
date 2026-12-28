import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { CodexFollowUps } from "./codex-follow-ups";
import { CodexTurnNotStartedError } from "../shared/codex-turn-controls";
import { UnconfirmedDeliveryError } from "../shared/codex-message";
import { findCodexProcesses } from "./codex-discovery";
import { CodexInstance } from "../shared/codex-instances";
import { CodexProjectSessions } from "./codex-project-sessions";

const requestId = () => Date.now() + "-" + randomUUID();
const sessionId = randomUUID();
const target = { kind: "inbox" as const, id: "completion-1", updatedAt: 1, sessionId };
const instance: CodexInstance = { workspace: process.cwd(), codexPid: 42, codexStartedAt: new Date(2000).toISOString(),
  vscodePid: 13, vscodeStartedAt: new Date(1000).toISOString(), vscodeMainPid: 1 };
const processes = [
  { name: "Code.exe", pid: 13, parentPid: 1, startedAt: instance.vscodeStartedAt },
  { name: "codex.exe", pid: 42, parentPid: 13, startedAt: instance.codexStartedAt, executablePath: "codex.exe" },
  { name: "node_repl.exe", pid: 43, parentPid: 42, startedAt: instance.codexStartedAt },
  { name: "codex.exe", pid: 44, parentPid: 43, startedAt: instance.codexStartedAt },
];

async function fixture() {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "tray-follow-ups-")), "receipts.json");
  const request = { action: "enqueue" as const, target, text: "Private queue payload", requestId: requestId() };
  const card = { source: "codex", id: target.id, updatedAt: 1, codexSessionId: sessionId, project: process.cwd(),
    title: "Question", createdAt: 1, state: "pending" as const };
  const queue: any[] = [], data: any[] = [];
  const rpc = jest.fn(async (method: string, params: any): Promise<any> => {
    if (method === "thread/queue/add") {
      const saved = JSON.parse(await fs.readFile(file, "utf8")).records.find((row: any) => row.clientId === params.clientUserMessageId);
      expect(saved.requestId).toBeTruthy();
      return { queuedSubmission: { id: "q", clientUserMessageId: params.clientUserMessageId } };
    }
    if (method === "thread/turns/list") return { data };
    throw new Error("unexpected " + method);
  });
  const services = {
    projects: { owns: jest.fn(() => false), queueClient: jest.fn(async () => ({ client: { request: rpc, close: jest.fn() }, profile: "local", queue })) },
    instances: jest.fn(() => [instance]), messages: { queueInstance: jest.fn(async () => instance) },
    direct: jest.fn(async () => false), verify: jest.fn(async () => true),
    attention: { get: jest.fn(() => card), setState: jest.fn(async () => {}) },
  };
  const start = async () => { const f = new CodexFollowUps(file, services); await f.initialize(); return f; };
  const service = await start();
  const receipt = { action: "receipt" as const, requestId: request.requestId };
  return { service, services, start, request, receipt, queue, data, rpc, file, card };
}

test("nested helpers do not create another editor instance", () => {
  expect(findCodexProcesses(processes).map(row => row.codex.pid)).toEqual([42]);
});

test("same request deduplicates across restart, receipts are private and only exact admission dismisses", async () => {
  const f = await fixture();
  expect(await f.service.handle("desktop", { action: "route", target })).toEqual({ state: "available" });
  expect(await f.service.handle("desktop", f.request)).toMatchObject({ state: "queued" });
  const clientId = f.rpc.mock.calls[0][1].clientUserMessageId;
  expect(await fs.readFile(f.file, "utf8")).not.toContain(f.request.text);
  f.service.close();
  const second = await f.start();
  expect(await second.handle("desktop", f.request)).toMatchObject({ state: "queued" });
  expect(await second.handle("web:other", f.receipt)).toMatchObject({ state: "unknown" });
  expect(await second.handle("desktop", { ...f.request, text: "different" })).toMatchObject({ state: "rejected" });
  f.data.push({ id: "wrong", items: [{ type: "userMessage", clientId: "other" }, { type: "agentMessage", clientId }] });
  await second.reconcile();
  expect(f.services.attention.setState).not.toHaveBeenCalled();
  f.data.push({ id: "right", items: [{ type: "userMessage", clientId }] });
  await second.reconcile();
  await second.reconcile();
  expect(await second.handle("desktop", f.receipt)).toMatchObject({ state: "confirmed", turnId: "right", sessionId });
  expect(f.services.attention.setState).toHaveBeenCalledTimes(1);
  expect(f.services.attention.setState).toHaveBeenCalledWith("codex", target.id, "done", { updatedAt: 1, sessionId });
  expect(f.rpc.mock.calls.filter(([method]) => method === "thread/queue/add")).toHaveLength(1);
  second.close();
});

test("lost reply, closed thread and later pickup do not replay or dismiss a changed card", async () => {
  const f = await fixture();
  f.rpc.mockRejectedValueOnce(new UnconfirmedDeliveryError("lost reply"));
  expect(await f.service.handle("web:a", f.request)).toMatchObject({ state: "unknown" });
  const clientId = f.rpc.mock.calls[0][1].clientUserMessageId;
  f.services.instances.mockReturnValueOnce([]);
  await f.service.reconcile();
  expect(await f.service.handle("web:a", { ...f.request, requestId: requestId() })).toMatchObject({ state: "rejected" });
  f.queue.push({ id: "late", clientUserMessageId: clientId });
  await f.service.reconcile();
  expect(await f.service.handle("web:a", f.receipt)).toMatchObject({ state: "queued" });
  f.queue.pop(); f.card.updatedAt++;
  f.data.push({ id: "turn", items: [{ type: "userMessage", clientId }] });
  await f.service.reconcile();
  expect(await f.service.handle("web:a", f.receipt)).toMatchObject({ state: "confirmed" });
  expect(f.services.attention.setState).not.toHaveBeenCalled();
  expect(f.rpc.mock.calls.filter(([method]) => method === "thread/queue/add")).toHaveLength(1);
  f.service.close();
});

test("direct, stale, duplicate workspace and non-text cases cannot enter the queue", async () => {
  const f = await fixture();
  f.services.direct.mockResolvedValueOnce(true);
  expect(await f.service.handle("desktop", { action: "route", target })).toEqual({ state: "direct" });
  f.services.verify.mockResolvedValueOnce(false);
  expect(await f.service.handle("desktop", f.request)).toMatchObject({ state: "rejected" });
  f.services.instances.mockReturnValueOnce([instance, { ...instance, codexPid: 55 }]);
  expect(await f.service.handle("desktop", f.request)).toMatchObject({ state: "rejected" });
  for (const extra of [{ text: " " }, { text: "<send_user_message_question_reply>..." }, { options: {} }, { attachments: [] }]) {
    expect(await f.service.handle("desktop", { ...f.request, ...extra })).toMatchObject({ state: "rejected" });
  }
  expect(f.rpc).not.toHaveBeenCalled();
  f.service.close();
});

test("instance selection is revalidated and a definite refusal permits a new request", async () => {
  const f = await fixture();
  const input = { ...f.request, target: { kind: "instance" as const, instance, sessionId } };
  f.rpc.mockRejectedValueOnce(new CodexTurnNotStartedError("rejected"));
  expect(await f.service.handle("desktop", input)).toMatchObject({ state: "rejected" });
  expect(f.services.messages.queueInstance).toHaveBeenCalledWith(instance, sessionId);
  f.request.requestId = requestId();
  const results = await Promise.all([f.service.handle("desktop", f.request), f.service.handle("web:a", { ...f.request, requestId: requestId() })]);
  expect(results.filter(r => r.state === "queued")).toHaveLength(1);
  expect(f.rpc).toHaveBeenCalledTimes(2);
  f.service.close();
});

test("late receipt reconciliation advances through history and stops after the exact user item", async () => {
  const f = await fixture();
  await f.service.handle("desktop", f.request);
  const clientId = f.rpc.mock.calls[0][1].clientUserMessageId;
  f.rpc.mockResolvedValueOnce({ data: [{ startedAt: Math.floor(Date.now() / 1000), items: [] }], nextCursor: "older" });
  await f.service.reconcile();
  expect(f.services.attention.setState).not.toHaveBeenCalled();
  f.data.push({ id: "older-turn", items: [{ type: "userMessage", clientId }] });
  await f.service.reconcile();
  expect(f.rpc).toHaveBeenLastCalledWith("thread/turns/list", expect.objectContaining({ cursor: "older", threadId: sessionId }));
  expect(await f.service.handle("desktop", f.receipt)).toMatchObject({ state: "confirmed", turnId: "older-turn" });
  f.service.close();
});

test("unreadable receipts never get replaced by an empty ledger", async () => {
  const f = await fixture();
  await fs.writeFile(f.file, "{incomplete");
  const fresh = new CodexFollowUps(f.file, f.services);
  await expect(fresh.initialize()).rejects.toThrow();
  expect(await fresh.handle("desktop", f.request)).toMatchObject({ state: "rejected" });
  expect(await fs.readFile(f.file, "utf8")).toBe("{incomplete");
  expect(f.rpc).not.toHaveBeenCalled();
  f.service.close();
});

test("the selected runtime must return the exact thread, local profile and matching project without resuming", async () => {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
  const thread = { cwd: process.cwd(), id: sessionId, path: path.join(root, "rollout-" + sessionId + ".jsonl") };
  const request = jest.fn(async (method: string): Promise<any> => method === "thread/read" ? { thread } : { data: [] });
  const projects = new CodexProjectSessions({ processes: async () => processes, createClient: () => ({ request, close() {} }) });
  for (const changed of [{ id: "another" }, { cwd: os.tmpdir() }, { path: path.join(os.tmpdir(), sessionId) },
    { environments: [{ environmentId: "remote" }] }]) {
    request.mockResolvedValueOnce({ thread: { ...thread, ...changed } });
    await expect(projects.queueClient(instance, sessionId)).rejects.toThrow("verify");
  }
  await expect(projects.queueClient(instance, sessionId)).resolves.toMatchObject({ queue: [] });
  expect(request.mock.calls.map(call => call[0])).not.toContain("thread/resume");
  projects.close();
});
