// Built desktop preload and phone PWA, one disposable profile, no live Codex messages.
require("./smoke-run.cjs").supervise(__filename);
const assert = require("assert").strict;
const { app, BrowserWindow } = require("electron");
const fs = require("fs"), os = require("os"), path = require("path");
require("./smoke-environment.cjs");
const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tray-draft-sync-"));
app.setName("Draft sync fixture " + process.pid);
Object.assign(process.env, { TRAY_PLATFORM_USER_DATA: dir, TRAY_PLATFORM_PORT: "0", WATCH_MODE: "", BREADITOR_DEV_MODE: "" });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(label, predicate) {
  const end = Date.now() + 20000;
  while (Date.now() < end) { if (await predicate()) return; await sleep(50); }
  throw Error("Timed out waiting for " + label);
}
const evaluate = (win, fn, ...args) => win.webContents.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
const selector = "[data-codex-message] [data-message-input]";
const read = (win, query = selector) => evaluate(win, q => {
  const field = document.querySelector(q);
  return field?.value ?? field?.textContent;
}, query);
const type = (win, value, query = selector) => evaluate(win, (q, text) => {
  const field = document.querySelector(q);
  if (field.tagName === "TEXTAREA") field.value = text; else field.textContent = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}, query, value);
let web, phone;
async function run() {
  const { mainWindow: desktop, attention, codexMessages, codexQuestions, drafts, codexInstanceMessages, codexInstances } =
    await require("../dist/main/index.js").applicationReady;
  desktop.webContents.setAudioMuted(true); desktop.hide();
  const backend = path.join(dir, "backend.cjs");
  require("esbuild").buildSync({ stdin: { contents: ["attention-web", "attention-operations", "web-receipts"]
    .map(name => "export * from './src/main/" + name + "';").join("\n"), resolveDir: root },
    outfile: backend, bundle: true, platform: "node", target: "node16" });
  const { createAttentionWeb, attentionOperations, WebReceipts } = require(backend);
  const receipts = new WebReceipts(path.join(dir, "receipts.json"));
  await receipts.initialize();
  const config = { allowedUsers: ["fixture"], origin: "", port: 0 };
  const settings = async () => ({ available: false, models: [], current: {} });
  codexMessages.turnSettings = codexInstanceMessages.turnSettings = settings;
  codexInstanceMessages.conversations = async () => [{ id: "existing", title: "Saved", lastActiveAt: 1 }];
  web = createAttentionWeb({ config, attention, receipts, push: {}, assets: path.join(root, "dist/web"),
    codex: { messages: codexInstanceMessages, instances: codexInstances, drafts },
    operations: attentionOperations(attention, codexMessages, codexQuestions) });
  web.server.prependListener("request", req => { req.headers["tailscale-user-login"] = "fixture"; });
  await new Promise(resolve => web.server.listen(0, "127.0.0.1", resolve));
  config.origin = "http://127.0.0.1:" + web.server.address().port;
  const attempts = [];
  codexMessages.send = (_item, text) => new Promise(resolve => attempts.push({ text, resolve }));
  const id = "completion-" + "a".repeat(64);
  await attention.upsert("codex", id, { title: "Fixture", codexSessionId: "test-session" });
  phone = new BrowserWindow({ show: false, width: 390, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  await phone.loadURL(config.origin);
  await wait("both editors", async () => await read(desktop) === "" && await read(phone) === "");
  const original = "Desktop <literal>\nline two";
  await type(desktop, original);
  await wait("desktop to phone", async () => await read(phone) === original);
  await phone.loadURL(config.origin);
  await wait("phone reload", async () => await read(phone) === original);
  await type(phone, "return to desktop");
  await wait("phone to desktop", async () => await read(desktop) === "return to desktop");
  assert.equal(attempts.length, 0);
  await Promise.all([type(phone, "phone edit"), type(desktop, "desktop edit")]);
  const hasConflict = win => evaluate(win, () => [...document.querySelectorAll("[data-draft-sync] button")].some(b => b.textContent === "Keep mine"));
  await wait("concurrent edit warning", async () => await hasConflict(phone) || await hasConflict(desktop));
  assert.equal(await read(phone), "phone edit");
  assert.equal(await read(desktop), "desktop edit");
  const losing = await hasConflict(phone) ? phone : desktop;
  const kept = await read(losing);
  await evaluate(losing, () => [...document.querySelectorAll("[data-draft-sync] button")].find(b => b.textContent === "Keep mine").click());
  await wait("explicit resolution", async () => await read(phone) === kept && await read(desktop) === kept);
  const entry = drafts.list()[0];
  await drafts.save({ key: entry.key, base: entry.revision, value: { text: "needs files", attachments: true } });
  await wait("missing file reminder", () => evaluate(phone, () =>
    document.querySelector("[data-draft-sync]").textContent.includes("Reselect attachments") &&
    document.querySelector('[data-codex-message] [type="submit"]').disabled));
  await evaluate(phone, () => [...document.querySelectorAll("[data-draft-sync] button")].find(b => b.textContent === "Continue without files").click());
  await wait("cleared reminder", () => evaluate(desktop, () => !document.querySelector('[data-codex-message] [type="submit"]').disabled));
  const send = () => evaluate(desktop, () => document.querySelector('[data-codex-message] [type="submit"]').click());
  await send();
  await wait("held send", () => attempts.length === 1);
  await type(phone, "newer text");
  await wait("second-device edit", () => drafts.list()[0]?.value.text === "newer text");
  attempts[0].resolve({ sessionId: "test-session", turnId: "a", delivery: "started" });
  await wait("late send preserved newer edit", async () => await read(desktop) === "newer text" && attention.get("codex", id).state === "done");
  await attention.setState("codex", id, "pending");
  await send();
  await wait("second delivery", () => attempts.length === 2);
  attempts[1].resolve({ sessionId: "test-session", turnId: "b", delivery: "started" });
  await wait("confirmed revision cleared", async () => drafts.list().length === 0 && !(await read(phone)));
  assert.deepEqual(attempts.map(row => row.text), ["needs files", "newer text"]);

  const workspace = "D:/fixture/project";
  const row = { codexPid: 42, codexStartedAt: new Date(1000).toISOString(), vscodePid: 43,
    vscodeStartedAt: new Date(500).toISOString(), vscodeMainPid: 1, title: "Draft fixture", workspace };
  await codexInstances.refresh();
  codexInstances.options.scan = async () => ({ instances: [row] });
  await codexInstances.refresh();
  await drafts.save({ key: "project:" + workspace, base: null, value: {
    text: "check destination", attachments: false, instance: "retired", conversation: "existing" } });
  await evaluate(phone, () => document.querySelector('[role="tab"][aria-controls="codex-instances"]').click());
  await wait("fixture instance", () => evaluate(phone, () => !!document.querySelector('[data-codex-pid="42"] [data-instance-menu-toggle]')));
  await evaluate(phone, () => {
    document.querySelector('[data-codex-pid="42"] [data-instance-menu-toggle]').click();
    document.querySelector("[data-message-codex]").click();
  });
  const editor = "[data-codex-instance-composer] [data-message-input]";
  await wait("replacement process draft", async () => await read(phone, editor) === "check destination" &&
    await evaluate(phone, () => !!document.querySelector('[data-codex-instance-composer] option[value="existing"]')));
  assert(await evaluate(phone, () => {
    const panel = document.querySelector("[data-codex-instance-composer]");
    return panel.querySelector("select").value === "__missing__" && panel.querySelector('[type="submit"]').disabled;
  }));
  assert.equal(attempts.length, 2);
  console.log("PASS bidirectional draft sync, reload, conflict choice, files, receipt races and process replacement");
}
run().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) { phone?.destroy(); web?.close(); app.exit(code); }
