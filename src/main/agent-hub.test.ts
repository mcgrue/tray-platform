import { WebReceipts, webRequestContext } from "./web-receipts";
import http from "http";
import path from "path";
import os from "os";
import { promises as fs } from "fs";
import { createHash, randomBytes } from "crypto";
import { AgentHub } from "./agent-hub";
import { AttentionService } from "./attention-service";
import { createAttentionWeb } from "./attention-web";
import { routeAgents } from "./agent-routing";
import { instanceKey } from "../shared/agents";

const origin = "https://hub.fixture.ts.net";
const token = randomBytes(32).toString("hex");
let dir: string, hub: AgentHub, attention: AttentionService, port: number, web: ReturnType<typeof createAttentionWeb>;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tray-agents-"));
  await fs.mkdir(path.join(dir, "peers"));
  await fs.writeFile(path.join(dir, "peers", "ubuntu-wsl.sha256"), createHash("sha256").update(token).digest("hex"));
  attention = new AttentionService(path.join(dir, "attention.json")); await attention.initialize();
  hub = new AgentHub(dir, attention); await hub.initialize();
  web = createAttentionWeb({ config: { origin, allowedUsers: ["user"], port: 22223 }, attention, hub,
    assets: dir, operations: {} as any, receipts: {} as any, push: {} as any });
  await new Promise<void>(resolve => web.server.listen(0, "127.0.0.1", resolve));
  port = (web.server.address() as any).port;
});
afterEach(() => { hub.close(); web.close(); attention.close(); });
function request(route: string, value: any, headers = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/agents/v1/ubuntu-wsl/" + route, method: "POST",
      headers: { host: new URL(origin).host, "tailscale-user-login": "user", "content-type": "application/json", authorization: "Bearer " + token, ...headers } },
      res => { let text = ""; res.on("data", chunk => { text += chunk; }); res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) })); });
    req.on("error", reject); req.end(JSON.stringify(value));
  });
}
const row = { codexPid: 5, vscodePid: 4, vscodeMainPid: 3, codexStartedAt: "2026-10-20T00:00:00Z", vscodeStartedAt: "2026-10-19T00:00:00Z" };
const event = { source: "codex", id: "same-id", title: "WSL question", state: "pending", updatedAt: 100, codexSessionId: "thread" };

test("machine scope survives replay, local dismissal and hub restart", async () => {
  await attention.upsert("codex", event.id, { title: "Windows" });
  const sync = () => request("sync", { instances: [row], items: [event] });
  expect((await sync()).status).toBe(200);
  const remote = "agent.ubuntu-wsl.codex";
  await attention.setState(remote, event.id, "done");
  const original = attention.get(remote, event.id);
  expect((await sync()).status).toBe(200);
  expect(attention.get(remote, event.id)).toEqual(original);
  expect(attention.get("codex", event.id)?.title).toBe("Windows");
  const routed = routeAgents(hub, attention, { operations: {}, codexInstanceMessages: {} } as any, { list: () => ({ instances: [row], scanning: false, supported: true }) } as any);
  expect(new Set(routed.instances.list().instances.map(instanceKey)).size).toBe(2);
  const restart = new AgentHub(dir, attention); await restart.initialize();
  try { expect(restart.list()[0].offline).toBe(true); await expect(restart.command("ubuntu-wsl", "questions", {})).rejects.toThrow(/offline/); }
  finally { restart.close(); }
});
test("each command is handed out once and its owner can reconcile a receipt", async () => {
  await request("sync", { instances: [], items: [] });
  const pending = hub.command("ubuntu-wsl", "message", { id: "example" });
  const command = (await request("poll", {})).body.command;
  const result = { sessionId: "thread", turnId: "turn", delivery: "started" };
  const receipt = { id: command.id, durable: true, ok: true, result };
  expect((await request("receipt", receipt)).status).toBe(200);
  expect(await pending).toEqual(result);
  expect((await request("receipt", receipt)).status).toBe(200);
  expect(JSON.parse(await fs.readFile(path.join(dir, "receipts", "ubuntu-wsl", command.id + ".json"), "utf8")).result).toEqual(result);
});
test("peer endpoints require both Serve identity and the paired agent credential and reject browser origins", async () => {
  const input = { instances: [], items: [] };
  for (const headers of [{ origin }, { "tailscale-user-login": "other" }, { authorization: "" }, { host: "elsewhere" }])
    expect((await request("sync", input, headers)).status).toBe(403);
  await fs.writeFile(path.join(dir, "peers", "ubuntu-wsl.sha256"), "revoked");
  expect((await request("poll", {})).status).toBe(403);
});

test("a late agent receipt recovers the original PWA request after hub restart", async () => {
  const receipts = new WebReceipts(path.join(dir, "web.json")); await receipts.initialize();
  const id = Date.now() + "-564e1ff1-e9ee-47cf-acca-348ac70c5ae2";
  await request("sync", { instances: [], items: [] });
  const started = webRequestContext.run({ owner: "owner", id }, () => hub.command("ubuntu-wsl", "answer", {}));
  const uncertain = started.catch(() => undefined);
  const command = (await request("poll", {})).body.command;
  await receipts.run("owner", id, { action: "answer" }, async () => { throw new Error("Connection interrupted"); });
  expect(receipts.get("owner", id)?.state).toBe("unknown");
  hub.close(); await uncertain;
  const recovered = new AgentHub(dir, attention); await recovered.initialize(); recovered.webReceipts = receipts;
  const server = http.createServer((req, res) => { void recovered.handle(req, res); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const originalPort = port; port = (server.address() as any).port;
  try {
    const receipt = { id: command.id, durable: true, ok: true, result: { remainingQuestions: 0 } };
    expect((await request("receipt", receipt)).status).toBe(200);
    expect((await request("receipt", receipt)).status).toBe(200);
    expect(receipts.get("owner", id)).toMatchObject({ state: "succeeded", result: receipt.result });
    expect(receipts.get("other-user", id)).toBeUndefined();
  } finally { port = originalPort; server.close(); recovered.close(); }
});
