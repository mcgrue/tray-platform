// Exercise the built Electron and phone interfaces against two actual runtimes.
// Only instance enumeration is substituted. No requests to live Codex projects.
require("./smoke-run.cjs").supervise(__filename);
const { app, BrowserWindow } = require("electron");
const { fixture, wait, sleep } = require("./codex-pilot-fixture.cjs");
const fs = require("fs"), path = require("path"), assert = require("assert").strict;
require("./smoke-environment.cjs");
let f, web, phone, owner, application;
app.setName("Tray queue smoke " + process.pid);
async function run() {
  f = await fixture();
  const { CodexAppServer, createAttentionWeb, WebReceipts, attentionOperations } = f.api;
  Object.assign(process.env, f.env);
  // An unconnected pilot endpoint prevents any contact with a user's router.
  const events = [];
  owner = new CodexAppServer(f.exe, f.cwd, { env: f.env, notification(method, params) { events.push({ method, params }); } });
  const { thread } = await owner.request("thread/start", { cwd: f.cwd, model: "gpt-6.1-sol", modelProvider: "fixture",
    approvalPolicy: "never", sandbox: "read-only", ephemeral: false });
  const id = thread.id;
  f.hold();
  const busy = (await owner.request("turn/start", { threadId: id, input: [{ type: "text", text: "seed" }] })).turn.id;
  await wait("local model hold", f.blocked);
  application = await require("../dist/main/index.js").applicationReady;
  const { mainWindow: desktop, codexInstances, codexInstanceMessages, codexMessages, codexProjects, followUps, attention } = application;
  desktop.hide(); desktop.webContents.setAudioMuted(true);
  await codexInstances.refresh();
  codexInstances.options.activity?.close(); codexInstances.options.activity = undefined;
  const row = { workspace: f.cwd, codexPid: 42, codexStartedAt: new Date(2000).toISOString(),
    vscodePid: 12, vscodeStartedAt: new Date(1000).toISOString(), vscodeMainPid: 1, title: "Local queue test" };
  codexInstances.options.scan = async () => ({ instances: [] });
  codexInstanceMessages.options.verifyProcesses = followUps.services.verify = async () => true;
  codexProjects.options.processes = async () => [
    { pid: 42, startedAt: row.codexStartedAt, parentPid: 12, name: "codex.exe", executablePath: f.exe },
    { pid: 12, startedAt: row.vscodeStartedAt, parentPid: 1, name: "Code.exe" }];
  await codexInstances.refresh();
  const config = { allowedUsers: ["fixture"], origin: "", port: 0 };
  const receipts = new WebReceipts(path.join(f.root, "web-receipts.json")); await receipts.initialize();
  web = createAttentionWeb({ config, attention, receipts, push: {}, assets: path.resolve("dist/web"),
    codex: { followUps, messages: codexInstanceMessages, instances: codexInstances },
    operations: attentionOperations(attention, codexMessages, {}) });
  web.server.prependListener("request", req => { req.headers["tailscale-user-login"] = "fixture"; });
  await new Promise(resolve => web.server.listen(0, "127.0.0.1", resolve));
  config.origin = "http://127.0.0.1:" + web.server.address().port;
  phone = new BrowserWindow({ show: false, width: 390, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  await phone.loadURL(config.origin);
  const evaluate = (window, fn, ...args) => window.webContents.executeJavaScript("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const records = () => JSON.parse(fs.readFileSync(path.join(f.root, "codex-queue.json"))).records;
  const code = "completion-" + "d".repeat(64);
  await attention.upsert("codex", code, { title: "Queue test", project: f.cwd, codexSessionId: id });
  const queued = selector => !!document.querySelector(selector + " [data-queue-follow-up]:not([hidden])");
  const type = (selector, text, click) => {
    const root = document.querySelector(selector), field = root.querySelector("[data-message-input]");
    if (field.tagName === "TEXTAREA") field.value = text; else field.textContent = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const button = root.querySelector("[data-queue-follow-up]");
    if (click) {
      if (button.matches(":disabled") || button.hidden || button.textContent !== "Queue follow-up") throw Error("Queue action unavailable");
      button.click();
    }
  };
  const inbox = "[data-codex-message]", compose = "[data-codex-instance-composer]";
  const unavailable = () => !!document.querySelector("[data-queue-status]")?.textContent.includes("Could not verify");
  await wait("inventory still missing", async () => await evaluate(desktop, unavailable) && await evaluate(phone, unavailable));
  codexInstances.options.scan = async () => ({ instances: [row] });
  await codexInstances.refresh();
  await wait("desktop and phone queue actions after inventory arrived", async () => await evaluate(desktop, queued, inbox) && await evaluate(phone, queued, inbox));
  await evaluate(phone, () => document.querySelector("[data-attention-disclosure]")?.click());
  await evaluate(phone, type, inbox, "Phone busy follow-up", true);
  await wait("queue acknowledged", () => fs.existsSync(path.join(f.root, "codex-queue.json")) && records()[0]?.queueId);
  assert.equal(attention.get("codex", code).state, "pending");
  assert.equal(f.requests.length, 1);
  await evaluate(phone, type, inbox, "preserve these edits", false);
  f.release();
  await wait("confirmed admission", () => attention.get("codex", code).state === "done");
  await wait("phone confirmation", () => evaluate(phone, () => document.querySelector("[data-queue-status]").textContent.includes("delivered")));
  assert.equal(await evaluate(phone, () => document.querySelector("[data-codex-message] [data-message-input]").textContent), "preserve these edits");
  console.log("Phone busy queue, delayed dismissal and draft protection passed.");
  await evaluate(desktop, () => {
    document.querySelector('[role="tab"][aria-controls="codex-instances"]').click();
    document.querySelector('[data-codex-pid="42"] [data-instance-menu-toggle]').click();
    document.querySelector("[data-message-codex]").click();
  });
  await wait("saved thread offered", () => evaluate(desktop, id => !!document.querySelector('[data-codex-instance-composer] option[value="' + id + '"]'), id));
  await evaluate(desktop, id => {
    const field = document.querySelector("[data-codex-instance-composer] select");
    field.value = id; field.dispatchEvent(new Event("change", { bubbles: true }));
  }, id);
  await wait("desktop queue button", () => evaluate(desktop, queued, compose));
  await evaluate(desktop, type, compose, "Desktop idle follow-up", true);
  await wait("idle confirmation", () => records()[1]?.turnId, 35000);
  await wait("desktop confirmation", () => evaluate(desktop, () => !document.querySelector("[data-codex-instance-composer] [data-message-input]").value));
  const log = records();
  assert.equal(log.length, 2);
  assert.equal(new Set([busy, ...log.map(r => r.turnId)]).size, 3);
  for (const entry of log) {
    const matches = events.filter(e => e.method === "item/started" && e.params.threadId === id && e.params.turnId === entry.turnId &&
      e.params.item.type === "userMessage" && e.params.item.clientId === entry.clientId);
    assert.equal(matches.length, 1);
  }
  assert.equal(f.requests.length, 3);
  console.log("PASS separate desktop and web receipts, exactly one pickup per follow-up", id, log.map(r => r.turnId));
}
run().then(() => finish(0), e => { console.error(e); finish(1); });
function finish(code) {
  phone?.destroy(); web?.close(); application?.followUps.close(); application?.codexProjects.close();
  owner?.close(); f?.close(); app.exit(code);
}
