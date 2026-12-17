// Run the bundled smoke inside Linux. It uses disposable hook history, a fixture Codex
// owner and a private TLS listener. The installed profile and open conversations stay isolated.
import assert from "assert";
import fs from "fs";
import path from "path";
import os from "os";
import net from "net";
import https from "https";
import { execFileSync, spawn, ChildProcess } from "child_process";
import { once } from "events";
import { createHash, randomBytes } from "crypto";
import { AgentHub } from "../src/main/agent-hub";
import { AttentionService } from "../src/main/attention-service";
import { routeAgents } from "../src/main/agent-routing";
import { sendJson } from "../src/main/attention-api";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tray-agent-roundtrip-"));
const home = path.join(directory, "codex"), agent = path.join(directory, "agent"), hubDir = path.join(directory, "hub");
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(label: string, fn: () => T | undefined) {
  const end = Date.now() + 20000;
  for (;;) { const result = fn(); if (result) return result; if (Date.now() >= end) throw Error("Timed out: " + label); await delay(100); }
}
async function port(server: net.Server) {
  server.listen(0, "127.0.0.1"); await once(server, "listening"); return (server.address() as net.AddressInfo).port;
}

async function run() {
  fs.mkdirSync(path.join(home, "ipc"), { recursive: true });
  fs.mkdirSync(path.join(home, "sessions", "2026", "11", "18"), { recursive: true });
  fs.mkdirSync(agent); fs.mkdirSync(path.join(hubDir, "peers"), { recursive: true });
  const session = "agent-smoke-session", turn = "agent-smoke-turn", call = "agent-smoke-call";
  const questions = [{ title: "Select a test color", options: ["blue", "green"] }];
  const filename = path.join(home, "sessions/2026/11/18/rollout-fixture-" + session + ".jsonl");
  fs.writeFileSync(filename, [
    { type: "session_meta", payload: { id: session } }, { type: "turn_context", payload: { turn_id: turn } },
    { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: call, arguments: JSON.stringify({ questions }) } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const inputs: any[] = [];
  const owner = net.createServer(socket => {
    let bytes = Buffer.alloc(0);
    socket.on("data", chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 4 && bytes.length >= bytes.readUInt32LE(0) + 4) {
        const size = bytes.readUInt32LE(0), req = JSON.parse(bytes.subarray(4, 4 + size).toString("utf8"));
        bytes = bytes.subarray(4 + size);
        if (req.type !== "request") continue;
        const response = { type: "response", resultType: "success", requestId: req.requestId, method: req.method, handledByClientId: "fixture-owner", result: {} };
        if (req.method === "initialize") response.result = { clientId: "fixture-tray" };
        else if (req.method === "thread-follower-steer-turn") { inputs.push(req.params); response.result = { result: { turnId: turn } }; }
        else assert.equal(req.method, "thread-owner-discovery");
        const payload = Buffer.from(JSON.stringify(response)), header = Buffer.alloc(4); header.writeUInt32LE(payload.length);
        socket.write(Buffer.concat([header, payload]));
      }
    });
  });
  owner.listen(path.join(home, "ipc/ipc.sock")); await once(owner, "listening");
  const cert = path.join(directory, "cert.pem"), key = path.join(directory, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert,
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const token = randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(hubDir, "peers", "pilot.sha256"), createHash("sha256").update(token).digest("hex"));
  const attention = new AttentionService(path.join(hubDir, "attention.json")); await attention.initialize();
  const hub = new AgentHub(hubDir, attention); await hub.initialize();
  let interruptReceipt = false, receiptInterrupted = false;
  const tls = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    if (interruptReceipt && req.url?.endsWith("/receipt")) {
      interruptReceipt = false; receiptInterrupted = true; req.socket.destroy(); return;
    }
    void hub.handle(req, res).catch(error => sendJson(res, error.status || 500, { error: error.message }));
  });
  const endpoint = await port(tls);
  const reserve = net.createServer(), hookPort = await port(reserve); await new Promise<void>(r => reserve.close(() => r()));
  fs.writeFileSync(path.join(agent, "config.json"), JSON.stringify({ agentId: "pilot", origin: "https://127.0.0.1:" + endpoint, token, hookPort }), { mode: 0o600 });
  const env = { ...process.env, CODEX_HOME: home, NODE_EXTRA_CA_CERTS: cert, TRAY_PLATFORM_ATTENTION_URL: "http://127.0.0.1:" + hookPort };
  let child: ChildProcess | undefined;
  function start() { child = spawn(process.execPath, [path.resolve("dist/agent/service.cjs"), agent], { env, stdio: "inherit" }); }
  async function stop() { if (child && child.exitCode === null && !child.signalCode) { const end = once(child, "exit"); child.kill(); await end; } }
  try {
    start(); await until("peer ready", () => hub.online("pilot"));
    const hook = { hook_event_name: "PreToolUse", tool_name: "request_user_input_async", cwd: directory,
      session_id: session, turn_id: turn, tool_use_id: call, tool_input: { questions } };
    execFileSync(process.execPath, [path.resolve("integrations/codex/attention-hook.cjs")], { env, input: JSON.stringify(hook) });
    const card = await until("remote question", () => attention.list().items[0]);
    assert.equal(card.source, "agent.pilot.codex");
    const routes = routeAgents(hub, attention, { operations: {}, codexInstanceMessages: {} } as any, {} as any);
    const detail = await routes.operations.questions(card.source, card.id);
    assert.equal(detail[0].title, questions[0].title);
    const answer = await routes.operations.answer(card.source, card.id, [{ index: 0, answer: "blue" }]);
    assert.equal(answer.remainingQuestions, 0);
    assert(inputs[0].input[0].text.includes('"answer":"blue"'));
    await until("resolved at hub", () => attention.get(card.source, card.id)?.state === "done");
    const localFile = path.join(directory, "pilot.txt"); fs.writeFileSync(localFile, "attachment bytes");
    interruptReceipt = true;
    const sending = routes.operations.message(card.source, card.id, { text: "attachment check", attachments: [{
      id: "ba8f5504-9fcb-4294-9d0a-a73ef6b0aee6", name: "pilot.txt", mimeType: "text/plain", image: false, size: 16, path: localFile,
    }] });
    await until("lost delivery receipt", () => receiptInterrupted);
    await stop(); start();
    await sending;
    const staged = inputs[1].attachments[0].path;
    assert(staged.startsWith(path.join(agent, "attachments") + "/")); assert.equal(fs.readFileSync(staged, "utf8"), "attachment bytes");
    await delay(2600);
    assert.equal(inputs.length, 2); assert.equal(attention.list().items.length, 1);
    console.log("PASS Linux agent: hook, question, answer, source-side attachment, restart without replay");
  } finally { await stop(); hub.close(); tls.close(); owner.close(); attention.close(); }
}
run().catch(error => { console.error(error); process.exit(1); });
