import { createHash, randomUUID } from "crypto";
import path from "path";
import { FollowUpRequest, FollowUpResult, FollowUpTarget } from "../shared/codex-queue";
import { CodexInstance } from "../shared/codex-instances";
import { isCodexSessionId, MAX_CODEX_MESSAGE_LENGTH } from "../shared/codex-message";
import { CodexTurnNotStartedError } from "../shared/codex-turn-controls";
import { CodexProjectSessions } from "./codex-project-sessions";
import { CodexInstanceMessages } from "./codex-instance-messages";
import { AttentionService } from "./attention-service";
import { readWebStore, writeWebStore } from "./web-store";

interface Entry {
  requestId: string; clientId: string; created: number; owner: string; fingerprint: string;
  sessionId: string; workspace: string; profile: string; pid: number; started: string;
  card?: { id: string; updatedAt: number };
  queueId?: string; turnId?: string; rejected?: boolean; dismissed?: boolean;
}
const workspace = (folder: string) => path.resolve(folder).replace(/^\\\\\?\\/, "").toLowerCase();
const day = 86400000;
const requestPattern = /^\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const refused = (reason: string): FollowUpResult => ({ state: "rejected", reason });

/** One durable ledger for desktop and authenticated web. Only enqueue writes to
 * Codex. All recovery paths, including startup, are read-only against Codex. */
export class CodexFollowUps {
  private entries: Entry[] = [];
  private writes = Promise.resolve();
  private running = false;
  private cursors = new Map<string, string>();
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(private file: string, private services: {
    projects: Pick<CodexProjectSessions, "owns" | "queueClient">;
    instances(): CodexInstance[];
    messages: Pick<CodexInstanceMessages, "queueInstance">;
    direct(id: string): Promise<boolean>;
    verify(row: CodexInstance): Promise<boolean>;
    attention: Pick<AttentionService, "get" | "setState">;
  }) {}

  async initialize() {
    const data = await readWebStore(this.file, { version: 1, records: [] as Entry[] });
    if (data.version !== 1 || !Array.isArray(data.records) || data.records.some(e => !e ||
      !requestPattern.test(e.requestId) || !isCodexSessionId(e.sessionId) || !isCodexSessionId(e.clientId) ||
      typeof e.owner !== "string" || typeof e.workspace !== "string" || typeof e.profile !== "string" ||
      !Number.isFinite(e.created))) throw new Error("Invalid Codex queue receipts.");
    this.entries = data.records;
    this.timer = setInterval(() => void this.reconcile(), 5000);
    this.timer.unref?.();
  }
  close() { this.closed = true; clearInterval(this.timer); }

  private persist(change: (entries: Entry[]) => Entry[]) {
    const work = this.writes.then(async () => {
      const records = change(this.entries);
      await writeWebStore(this.file, { version: 1, records });
      this.entries = records;
    });
    this.writes = work.catch(() => {});
    return work;
  }
  private update(entry: Entry, fields: Partial<Entry>) {
    return this.persist(rows => rows.map(row => row.requestId === entry.requestId ? { ...row, ...fields } : row));
  }
  private result(entry: Entry): FollowUpResult {
    const { requestId, sessionId, turnId } = entry;
    if (turnId) return { state: "confirmed", sessionId, turnId, requestId };
    if (entry.rejected) return refused("Codex rejected the follow-up. Your draft is preserved.");
    return { state: entry.queueId ? "queued" : "unknown", requestId };
  }
  private match(folder: string, pid?: number, started?: string) {
    const rows = this.services.instances().filter(row => row.workspace && workspace(row.workspace) === folder);
    return rows.find(row => row.codexPid === pid && row.codexStartedAt === started) ||
      (rows.length === 1 ? rows[0] : undefined);
  }
  private async resolve(target: FollowUpTarget) {
    if (target.kind === "instance") return this.services.messages.queueInstance(target.instance, target.sessionId);
    if (target.kind !== "inbox" || typeof target.id !== "string") throw new Error("Invalid target.");
    const item = this.services.attention.get("codex", target.id);
    if (!item?.project || item.codexSessionId !== target.sessionId || item.updatedAt !== target.updatedAt ||
      item.approval || !path.isAbsolute(item.project)) throw new Error("Refresh this Codex item.");
    const row = this.match(workspace(item.project), item.origin?.codexPid, item.origin?.codexStartedAt);
    if (!row || (item.origin && (row.codexPid !== item.origin.codexPid || row.codexStartedAt !== item.origin.codexStartedAt ||
      row.vscodePid !== item.origin.vscodePid || row.vscodeStartedAt !== item.origin.vscodeStartedAt))) {
      throw new Error("The original Codex window is unavailable. Choose the conversation in Codex Instances.");
    }
    return row;
  }

  async handle(owner: string, input: FollowUpRequest): Promise<FollowUpResult> {
    if (!input || typeof input !== "object") return refused("Invalid queue request.");
    if (input.action === "receipt") {
      const record = this.entries.find(row => row.requestId === input.requestId && row.owner === owner);
      return record ? this.result(record) : { state: "unknown", requestId: input.requestId };
    }
    if (this.closed || !this.timer) return refused("Queue is unavailable. Check Codex.");
    const target = input.target;
    if (!target || !isCodexSessionId(target.sessionId) || !["route", "enqueue"].includes(input.action)) {
      return refused("Choose an existing Codex conversation.");
    }
    const sessionId = target.sessionId;
    const submitting = input.action === "enqueue";
    const fingerprint = submitting ? createHash("sha256").update(JSON.stringify([target, input.text])).digest("hex") : "";
    if (submitting) {
      if (!requestPattern.test(input.requestId) || typeof input.text !== "string" || !input.text.trim() ||
        input.text.length > MAX_CODEX_MESSAGE_LENGTH || Object.keys(input).some(k => !["action","target","text","requestId"].includes(k)) ||
        /^<send_user_message_question_reply>/i.test(input.text.trimStart())) return refused("Queue accepts plain text follow-ups only.");
      const previous = this.entries.find(e => e.requestId === input.requestId);
      if (previous) return previous.owner === owner && previous.fingerprint === fingerprint
        ? this.result(previous) : refused("Request ID already used.");
      const age = Date.now() - Number(input.requestId.slice(0, 13));
      if (age > day || age < -60000) return refused("Request expired. Check Codex before trying again.");
    }
    const pending = this.entries.find(row => row.sessionId === sessionId && !row.turnId && !row.rejected);
    if (pending) return !submitting && pending.owner === owner ? this.result(pending)
      : refused("This conversation already has a pending follow-up. Check Codex.");
    const direct: FollowUpResult = submitting ? refused("Direct delivery is available. Refresh this conversation.") : { state: "direct" };
    if (this.services.projects.owns(sessionId)) return direct;
    let entry: Entry | undefined;
    try {
      const instance = await this.resolve(target);
      if (await this.services.direct(sessionId)) return direct;
      const { client, profile } = await this.services.projects.queueClient(instance, sessionId);
      if (!submitting) return { state: "available" };
      if (!instance.workspace || !await this.services.verify(instance) || this.services.projects.owns(sessionId) || this.closed) {
        return refused("The Codex instance changed. Refresh before queuing.");
      }
      if (target.kind === "inbox") {
        const current = await this.resolve(target);
        if (current.codexPid !== instance.codexPid || current.codexStartedAt !== instance.codexStartedAt) {
          return refused("The Codex window changed. Refresh before queuing.");
        }
      }
      const reservation: Entry = { requestId: input.requestId, clientId: randomUUID(), sessionId, profile, owner, fingerprint,
        created: Date.now(), workspace: workspace(instance.workspace), pid: instance.codexPid, started: instance.codexStartedAt,
        ...(target.kind === "inbox" && { card: { id: target.id, updatedAt: target.updatedAt } }) };
      await this.persist(rows => {
        if (rows.some(row => row.requestId === reservation.requestId ||
          (row.sessionId === sessionId && !row.turnId && !row.rejected))) throw new Error("Already pending.");
        const keep = rows.filter(row => (!row.turnId && !row.rejected) || row.created >= Date.now() - 7 * day);
        if (keep.length >= 10000) throw new Error("Too many receipts.");
        return [...keep, reservation];
      });
      entry = reservation;
      if (this.closed) throw new CodexTurnNotStartedError("Tray closed before queue submission.");
      const reply = await client.request("thread/queue/add", { threadId: sessionId, clientUserMessageId: entry.clientId,
        input: [{ type: "text", text: input.text, text_elements: [] }] });
      const queued = reply?.queuedSubmission;
      if (queued?.clientUserMessageId === entry.clientId && isCodexSessionId(queued.id)) {
        await this.update(entry, { queueId: queued.id });
      }
    } catch (error) {
      if (!entry) {
        if (submitting) {
          const existing = this.entries.find(row => row.requestId === input.requestId);
          if (existing?.owner === owner && existing.fingerprint === fingerprint) return this.result(existing);
        }
        return refused("Could not verify the local Codex thread, project and queue. Refresh conversations or open Codex.");
      }
      if (error instanceof CodexTurnNotStartedError) await this.update(entry, { rejected: true });
      // A lost or malformed acknowledgement leaves the reservation locked.
    }
    return this.result(this.entries.find(e => e.requestId === entry!.requestId)!);
  }

  async reconcile() {
    if (this.running || this.closed) return;
    this.running = true;
    try {
      for (const entry of this.entries) {
        if (this.closed) break;
        if (entry.rejected || (entry.turnId && (!entry.card || entry.dismissed))) continue;
        try {
          if (!entry.turnId) {
            const row = this.match(entry.workspace, entry.pid, entry.started);
            if (!row) continue;
            const { client, profile, queue } = await this.services.projects.queueClient(row, entry.sessionId);
            if (profile !== entry.profile) continue;
            const queued = queue.find(item => item.clientUserMessageId === entry.clientId);
            if (queued) {
              if (!entry.queueId && isCodexSessionId(queued.id)) await this.update(entry, { queueId: queued.id });
              continue;
            }
            // A restart may put the matching turn several pages back. Read at most
            // one page per poll, returning to the head once we pass submission.
            const cursor = this.cursors.get(entry.requestId);
            this.cursors.delete(entry.requestId);
            const turns = await client.request("thread/turns/list", { threadId: entry.sessionId, sortDirection: "desc",
              limit: 16, itemsView: "summary", ...(cursor && { cursor }) });
            const turn = turns?.data?.find((t: any) => t.items?.some((i: any) => i.type === "userMessage" && i.clientId === entry.clientId));
            if (!isCodexSessionId(turn?.id)) {
              if (turns?.data?.length && typeof turns.nextCursor === "string" && turns.nextCursor !== cursor &&
                !turns.data.some((t: any) => t.startedAt && t.startedAt * 1000 < entry.created - 60000)) {
                this.cursors.set(entry.requestId, turns.nextCursor);
              }
              continue;
            }
            await this.update(entry, { turnId: turn.id });
          }
          if (entry.card) {
            const item = this.services.attention.get("codex", entry.card.id);
            if (item?.state === "pending" && item.updatedAt === entry.card.updatedAt && item.codexSessionId === entry.sessionId) {
              await this.services.attention.setState("codex", item.id, "done", { updatedAt: entry.card.updatedAt, sessionId: entry.sessionId });
            }
            await this.update(entry, { dismissed: true });
          }
        } catch { /* An unavailable reader or failed write never justifies resubmission. */ }
      }
    } finally { this.running = false; }
  }
}
