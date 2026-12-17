import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { promises as fs } from "fs";
import { IncomingMessage, ServerResponse } from "http";
import path from "path";
import { webRequestContext, WebReceipts } from "./web-receipts";
import { CodexTurnNotStartedError } from "../shared/codex-turn-controls";
import { agentIdPattern } from "../shared/agents";
import { CodexInstance } from "../shared/codex-instances";
import { readJson, sendJson } from "./attention-api";
import { AttentionService, AttentionError } from "./attention-service";
import { readWebStore, writeWebStore } from "./web-store";

const staleMs = 30000;
export const agentBodyLimit = 32 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type AgentAction = "conversations" | "instanceSettings" | "instanceMessage" | "questions" | "answer" | "message" | "settings" | "approval" | "approve" | "file";
export interface AgentCommand { id: string; action: AgentAction; args: any; }
interface Pending { web?: { owner: string; id: string }; command: AgentCommand; agentId: string; dispatched: boolean; finish(result?: any, error?: string, rejected?: boolean): void; }

function inventory(rows: any, id: string): CodexInstance[] {
  if (!Array.isArray(rows) || rows.length > 128) throw new AttentionError("Invalid agent inventory");
  return rows.map(row => {
    if (!row || ![row.codexPid, row.vscodePid, row.vscodeMainPid].every(n => Number.isSafeInteger(n) && n > 0) ||
        ![row.codexStartedAt, row.vscodeStartedAt].every(t => typeof t === "string" && t.length <= 64 && Number.isFinite(Date.parse(t))))
      throw new AttentionError("Invalid agent process identity");
    return { agentId: id, codexPid: row.codexPid, codexStartedAt: row.codexStartedAt, vscodePid: row.vscodePid,
      vscodeStartedAt: row.vscodeStartedAt, vscodeMainPid: row.vscodeMainPid, title: id + " / " + String(row.title || "VS Code").slice(0, 200),
      workspace: typeof row.workspace === "string" ? row.workspace.slice(0, 2000) : undefined,
      workspaceKind: row.workspaceKind === "folder" ? "folder" : undefined,
      activity: ["idle", "working", "waiting"].includes(row.activity) ? row.activity : "unknown",
      activityCheckedAt: Date.now(), activityReason: row.activity === "unknown" ? "state-unavailable" : undefined };
  });
}

/** Only authenticated agent requests can claim work or complete their own receipts. */
export class AgentHub {
  webReceipts?: WebReceipts;
  private lastInventoryNotice = new Map<string, number>();
  private lastSeen = new Map<string, number>();
  private rows = new Map<string, CodexInstance[]>();
  private pending = new Map<string, Pending>();
  private polling = new Map<string, () => void>();
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private directory: string, private attention: AttentionService) {}
  async initialize() {
    const saved = await readWebStore<Record<string, CodexInstance[]>>(path.join(this.directory, "inventory.json"), {});
    for (const [id, rows] of Object.entries(saved)) if (agentIdPattern.test(id) && Array.isArray(rows)) this.rows.set(id, rows);
    this.attention.agentOnline = id => this.online(id);
    this.timer = setInterval(() => {
      for (const [id, last] of this.lastSeen) if (Date.now() - last >= staleMs) {
        this.lastSeen.delete(id); this.changed();
      }
    }, 2000);
    this.timer.unref();
  }
  private changed() { this.listeners.forEach(fn => fn()); this.attention.notifyAvailability(); }
  onChanged(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  online(id: string) { return Date.now() - (this.lastSeen.get(id) || 0) < staleMs; }
  list() {
    return [...this.rows.entries()].flatMap(([id, rows]) => rows.map(row => this.online(id) ? row :
      { ...row, offline: true, title: row.title + " (offline)", activity: "unknown" as const, activityReason: "connection-unavailable" as const }));
  }
  async command(agentId: string, action: AgentAction, args: any): Promise<any> {
    if (!this.online(agentId)) throw new AttentionError(agentId + " is offline", 503);
    if (this.pending.size >= 100) throw new AttentionError("Too many pending agent requests", 429);
    const command = { id: randomUUID(), action, args };
    return new Promise((resolve, reject) => {
      const finish = (result?: any, error?: string, rejected = false) => {
        clearTimeout(timer); this.pending.delete(command.id);
        if (error) reject(rejected ? new CodexTurnNotStartedError(error) : new AttentionError(error, 409)); else resolve(result);
      };
      const timer = setTimeout(() => finish(undefined, this.pending.get(command.id)?.dispatched
        ? "Delivery is uncertain. Check Codex before sending again. Receipt " + command.id : "Agent did not collect the request."), 65000);
      this.pending.set(command.id, { agentId, command, dispatched: false, finish, web: webRequestContext.getStore() });
      this.polling.get(agentId)?.();
    });
  }
  private receiptFile(agentId: string, id: string) { return path.join(this.directory, "receipts", agentId, id + ".json"); }

  private async authorize(id: string, header?: string) {
    if (!agentIdPattern.test(id) || !/^Bearer [a-f0-9]{64}$/.test(header || "")) throw new AttentionError("Agent credential required", 403);
    const hash = (await fs.readFile(path.join(this.directory, "peers", id + ".sha256"), "utf8").catch(() => "")).trim();
    if (!/^[a-f0-9]{64}$/.test(hash) || !timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(header!.slice(7)).digest()))
      throw new AttentionError("Agent credential revoked or invalid", 403);
  }
  private save: Promise<unknown> = Promise.resolve();
  async handle(req: IncomingMessage, res: ServerResponse) {
    const match = /^\/api\/agents\/v1\/([a-z0-9-]+)\/(sync|poll|receipt)$/.exec(req.url || "");
    if (!match || req.method !== "POST" || req.headers.origin || !/^application\/json\b/i.test(String(req.headers["content-type"])))
      throw new AttentionError("Invalid agent request", 403);
    const [, id, route] = match;
    const authorize = () => this.authorize(id, req.headers.authorization);
    await authorize();
    const body = await readJson(req, route === "receipt" ? agentBodyLimit : 4 * 1024 * 1024, 60000);
    const wasOnline = this.online(id); this.lastSeen.set(id, Date.now());
    if (!wasOnline) this.changed();
    if (route === "sync") {
      if (!Array.isArray(body.items) || body.items.length > 16) throw new AttentionError("Invalid event batch");
      const rows = inventory(body.instances, id);
      for (const item of body.items) await this.attention.importAgentItem(id, item);
      // Ignore observation time when deciding whether the persisted inventory changed.
      const signature = (list?: CodexInstance[]) => JSON.stringify(list, (key, value) => key === "activityCheckedAt" ? undefined : value);
      const previous = this.rows.get(id);
      this.rows.set(id, rows);
      const changed = signature(rows) !== signature(previous);
      if (changed) {
        const next = this.save.then(() => writeWebStore(path.join(this.directory, "inventory.json"), Object.fromEntries(this.rows)));
        this.save = next.catch(() => {}); await next;
      }
      if (changed || Date.now() - (this.lastInventoryNotice.get(id) || 0) >= 10000) {
        this.lastInventoryNotice.set(id, Date.now()); this.listeners.forEach(fn => fn());
      }
      sendJson(res, 200, { ok: true }); return;
    }
    if (route === "receipt") {
      if (!uuid.test(body.id) || typeof body.ok !== "boolean") throw new AttentionError("Invalid receipt");
      const pending = this.pending.get(body.id);
      if (pending && (pending.agentId !== id || !pending.dispatched)) throw new AttentionError("Unexpected receipt", 403);
      // A late receipt is retained even if the hub restarted or the caller timed out.
      if (body.durable === true) {
        const file = this.receiptFile(id, body.id);
        const saved = await readWebStore<any>(file, null);
        if (!saved) throw new AttentionError("Unknown command receipt", 404);
        const result = { id: body.id, ok: body.ok, result: body.result, error: body.error, ...(body.rejected === true ? { rejected: true } : {}), web: saved.web };
        if (saved.ok === undefined) await writeWebStore(file, result);
        else if (JSON.stringify(saved) !== JSON.stringify(result)) throw new AttentionError("Conflicting delivery receipt", 409);
        if (saved.web && body.ok) await this.webReceipts?.reconcile(saved.web.owner, saved.web.id, body.result);
      }
      pending?.finish(body.result, body.ok ? undefined : String(body.error || "Agent operation failed").slice(0, 1500), body.rejected === true);
      sendJson(res, 200, { ok: true }); return;
    }
    if (this.polling.has(id)) throw new AttentionError("Agent already polling", 409);
    const next = () => [...this.pending.values()].find(p => p.agentId === id && !p.dispatched);
    if (!next()) await new Promise<void>(resolve => {
      const wake = () => { clearTimeout(timer); res.off("close", wake); this.polling.delete(id); resolve(); };
      const timer = setTimeout(wake, 4500); this.polling.set(id, wake); res.once("close", wake);
    });
    if (res.destroyed) return;
    await authorize();
    const pending = next();
    if (pending) {
      pending.dispatched = true;
      if (["answer", "approve", "message", "instanceMessage"].includes(pending.command.action))
        await writeWebStore(this.receiptFile(id, pending.command.id), { id: pending.command.id, state: "unknown", web: pending.web });
    }
    sendJson(res, 200, { command: pending?.command || null });
  }
  close() {
    if (this.timer) clearInterval(this.timer);
    this.polling.forEach(wake => wake());
    this.pending.forEach(row => row.finish(undefined, "Hub closed. Check delivery before sending again."));
    this.listeners.clear();
  }
}
