import http from "http";
import https from "https";
import { createHash } from "crypto";
import path from "path";
import os from "os";
import { agentIdPattern } from "../shared/agents";
import { CodexTurnNotStartedError } from "../shared/codex-turn-controls";
import { MAX_CODEX_ATTACHMENTS } from "../shared/codex-attachments";
import { createAttentionApi, sendJson } from "../main/attention-api";
import { AttentionService } from "../main/attention-service";
import { attentionFileResponse } from "../main/attention-files";
import { AgentCommand } from "../main/agent-hub";
import { CodexAttachments } from "../main/codex-attachments";
import { CodexIpcClient } from "../main/codex-ipc";
import { createCodexRuntime } from "../main/codex-runtime";
import { readWebStore, writeWebStore } from "../main/web-store";
import { LinuxCodex } from "./linux-codex";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
interface Config { agentId: string; origin: string; token: string; hookPort?: number; }
interface Receipt { id: string; durable: boolean; ok: boolean; result?: unknown; error?: string; rejected?: boolean; }

function post(config: Config, route: string, value: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = https.request(new URL("/api/agents/v1/" + config.agentId + "/" + route, config.origin),
      { method: "POST", headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" } }, response => {
        const chunks: Buffer[] = []; let size = 0;
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 32 * 1024 * 1024) request.destroy(new Error("Hub response exceeded its limit"));
          else chunks.push(chunk);
        });
        response.on("end", () => {
          if (response.statusCode !== 200) return reject(new Error("Hub returned HTTP " + response.statusCode));
          try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("Invalid hub response")); }
        });
      });
    request.on("error", reject);
    request.setTimeout(60000, () => request.destroy(new Error("Hub timed out")));
    request.end(JSON.stringify(value));
  });
}

async function run(directory: string) {
  const config = await readWebStore<Config | null>(path.join(directory, "config.json"), null);
  if (!config || !agentIdPattern.test(config.agentId) || !/^[a-f0-9]{64}$/.test(config.token) ||
      new URL(config.origin).origin !== config.origin || !config.origin.startsWith("https://")) throw new Error("Invalid agent configuration");
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const inventory = new LinuxCodex(home);
  const attention = new AttentionService(path.join(directory, "attention.json")); await attention.initialize();
  if (attention.list().error) throw new Error("Cannot open local attention store");
  const attachments = new CodexAttachments(path.join(directory, "attachments")); await attachments.initialize();
  const runtime = await createCodexRuntime(attention, inventory, () => inventory.processes(), ids => inventory.verify(ids),
    () => new CodexIpcClient(path.join(home, "ipc", "ipc.sock")));
  const local = createAttentionApi({ attention, desktop: { listWindows: async () => [] } });
  const server = http.createServer((req, res) => {
    if (!/^\/api\/attention(?:$|\/codex\/)/.test(req.url || "")) return sendJson(res, 404, { error: "Unknown hook route" });
    void local(req, res);
  });
  const hookPort = config.hookPort ?? 22324;
  if (!Number.isInteger(hookPort) || hookPort < 1024 || hookPort > 65535) throw new Error("Invalid hook listener port");
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(hookPort, "127.0.0.1", resolve); });
  const resolveMessage = async (value: any) => {
    if (typeof value === "string") return value;
    if (!Array.isArray(value?.uploads) || value.uploads.length > MAX_CODEX_ATTACHMENTS) throw new Error("Invalid attachment transfer");
    const ids = [];
    for (const file of value.uploads) ids.push((await attachments.upload(file, "hub")).id);
    return attachments.message({ text: value.text, attachmentIds: ids }, "hub");
  };
  async function execute(command: AgentCommand) {
    const a = command.args, ops = runtime.operations, im = runtime.codexInstanceMessages;
    if (a.target && a.target.agentId !== config!.agentId) throw new Error("Wrong target agent");
    switch (command.action) {
      case "conversations": return im.conversations(a.target);
      case "instanceSettings": return im.turnSettings(a.target, a.conversationId);
      case "instanceMessage": return im.send(a.target, a.conversationId, await resolveMessage(a.message), a.options);
      case "settings": return ops.turnSettings(a.source, a.id);
      case "message": return ops.message(a.source, a.id, await resolveMessage(a.message), a.options);
      case "questions": return ops.questions(a.source, a.id);
      case "answer": return ops.answer(a.source, a.id, a.answers);
      case "approve": return ops.approve!(a.source, a.id, a.decision);
      case "file": {
        const item = attention.get(a.source, a.id);
        if (!item) throw new Error("Unknown attention item");
        const file = await attentionFileResponse(item, a.fileTarget, true, () => ops.questions(a.source, a.id), a.inline);
        return file.body.toString("base64");
      }
      default: throw new Error("Unsupported agent command");
    }
  }
  const stampsFile = path.join(directory, "acknowledged.json");
  const acknowledged = await readWebStore<Record<string, string>>(stampsFile, {});
  let lastScan = 0;
  async function sync() {
    if (Date.now() - lastScan >= 10000) { await inventory.refresh(); lastScan = Date.now(); }
    const batch = [];
    for (const item of attention.list().items) {
      const key = JSON.stringify([item.source, item.id]), stamp = createHash("sha256").update(JSON.stringify(item)).digest("hex");
      if (acknowledged[key] !== stamp) batch.push({ key, stamp, item });
      if (batch.length === 4) break;
    }
    await post(config!, "sync", { instances: inventory.list().instances, items: batch.map(row => row.item) });
    if (batch.length) {
      const next = { ...acknowledged };
      for (const row of batch) next[row.key] = row.stamp;
      await writeWebStore(stampsFile, next); Object.assign(acknowledged, next);
    }
    await wait(batch.length === 4 ? 0 : 2000);
  }
  const outbox = path.join(directory, "pending-receipt.json");
  async function poll() {
    const receipt = await readWebStore<Receipt | null>(outbox, null);
    if (receipt) {
      const final = await readWebStore<Receipt>(path.join(directory, "receipts", receipt.id + ".json"), receipt);
      await post(config!, "receipt", final); await writeWebStore(outbox, null);
    }
    const { command } = await post(config!, "poll", {});
    if (!command) return;
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(command.id)) throw new Error("Invalid command ID");
    const durable = ["answer", "approve", "message", "instanceMessage"].includes(command.action);
    const journal = path.join(directory, "receipts", command.id + ".json");
    let result = durable ? await readWebStore<Receipt | null>(journal, null) : null;
    if (!result) {
      result = { id: command.id, durable, ok: false, error: "Delivery is uncertain. Check Codex before resending." };
      if (durable) { await writeWebStore(journal, result); await writeWebStore(outbox, result); }
      try { result = { id: command.id, durable, ok: true, result: await execute(command) }; }
      catch (error) {
        result.error = String((error as Error).message).slice(0, 1500);
        if (error instanceof CodexTurnNotStartedError) result.rejected = true;
      }
      if (durable) await writeWebStore(journal, result);
    }
    if (durable) await writeWebStore(outbox, result);
    await post(config!, "receipt", result);
    if (durable) await writeWebStore(outbox, null);
  }
  async function loop(task: () => Promise<void>) {
    let backoff = 1000;
    for (;;) {
      try { await task(); backoff = 1000; }
      catch (error) { if (backoff === 1000) console.error(task.name + ": " + (error as Error).message);
        await wait(backoff); backoff = Math.min(15000, backoff * 2); }
    }
  }
  await Promise.all([loop(sync), loop(poll)]);
}

void run(process.argv[2] || path.join(os.homedir(), ".local", "share", "tray-platform-agent"))
  .catch(error => { console.error(error.message); process.exit(1); });
