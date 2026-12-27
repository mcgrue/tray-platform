// Built desktop and phone clients share an isolated inbox. Only the Codex
// transport is stubbed so we can hold, confirm, and fail individual sends.
require("./smoke-run.cjs").supervise(__filename);
const assert = require("assert").strict;
const fs = require("fs"), path = require("path"), os = require("os");
const { app, BrowserWindow } = require("electron");
require("./smoke-environment.cjs");
const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tray-send-dismissal-"));
app.setName("Inbox send smoke " + process.pid);
Object.assign(process.env, { TRAY_PLATFORM_USER_DATA: dir, TRAY_PLATFORM_PORT: "0", WATCH_MODE: "", BREADITOR_DEV_MODE: "" });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(label, predicate) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) { if (await predicate()) return; await sleep(40); }
  throw new Error("Timeout: " + label);
}
let web, phone;
async function run() {
  const { mainWindow: desktop, attention, codexMessages, codexQuestions } = await require("../dist/main/index.js").applicationReady;
  desktop.webContents.setAudioMuted(true); desktop.hide();
  const backend = path.join(dir, "backend.cjs");
  require("esbuild").buildSync({ stdin: { contents: ["attention-web", "attention-operations", "web-receipts"]
    .map(name => "export * from './src/main/" + name + "';").join("\n"), resolveDir: root },
    outfile: backend, bundle: true, platform: "node", target: "node16" });
  const { createAttentionWeb, attentionOperations, WebReceipts } = require(backend);
  const receipts = new WebReceipts(path.join(dir, "receipts.json"));
  await receipts.initialize();
  const config = { allowedUsers: ["fixture"], origin: "", port: 0 };
  web = createAttentionWeb({ config, attention, receipts, push: {}, assets: path.join(root, "dist/web"),
    operations: attentionOperations(attention, codexMessages, codexQuestions) });
  web.server.prependListener("request", req => { req.headers["tailscale-user-login"] = "fixture"; });
  await new Promise(resolve => web.server.listen(0, "127.0.0.1", resolve));
  config.origin = "http://127.0.0.1:" + web.server.address().port;
  const pending = [];
  codexMessages.send = (item, text) => new Promise((resolve, reject) => pending.push({ item, text, resolve, reject }));
  codexMessages.turnSettings = async () => ({ available: false, models: [], current: {} });
  const completion = "completion-" + "a".repeat(64), question = "question-" + "b".repeat(64);
  for (const id of [completion, question, "failure"]) {
    await attention.upsert("codex", id, { title: "Smoke " + id, codexSessionId: "fixture" });
  }
  phone = new BrowserWindow({ show: false, width: 390, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  await phone.loadURL(config.origin);
  const evaluate = (window, id, fn) => window.webContents.executeJavaScript(
    "(" + fn.toString() + ")([...document.querySelectorAll('article')].find(node => node.dataset.attentionKey === " +
    JSON.stringify(JSON.stringify(["codex", id])) + "))");
  const visible = (window, id) => evaluate(window, id, card => !!card && !card.hidden);
  for (const [window, id, delivery] of [[desktop, completion, "started"], [phone, question, "steered"], [phone, "failure", null]]) {
    await waitFor("visible in both clients", async () => await visible(desktop, id) && await visible(phone, id));
    await evaluate(window, id, card => {
      card.querySelector("[data-attention-disclosure]")?.click();
      const form = card.querySelector("[data-codex-message]");
      if (form.tagName === "DETAILS") form.open = true;
      const field = form.querySelector("[data-message-input]");
      if (field.tagName === "TEXTAREA") field.value = "continue"; else field.textContent = "continue";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      form.querySelector('button[type="submit"]').click();
    });
    await waitFor("send in flight", () => pending.length === 1);
    const attempt = pending.shift();
    assert.equal(attempt.item.id, id);
    assert.equal(attempt.text, "continue");
    assert.equal(attention.get("codex", id).state, "pending");
    assert(await visible(desktop, id) && await visible(phone, id));
    if (delivery) {
      attempt.resolve({ sessionId: "fixture", turnId: "turn", delivery });
      await waitFor("hidden in both Pending views", async () => !(await visible(desktop, id)) && !(await visible(phone, id)));
      assert.equal(attention.get("codex", id).state, "done");
    } else {
      attempt.reject(new Error("No acknowledgement"));
      await waitFor("local unconfirmed warning", () => evaluate(window, id, card => card.hidden &&
        !document.querySelector("#delivery").hidden && document.querySelector("[data-show-draft]")?.offsetWidth > 0));
      assert.equal(attention.get("codex", id).state, "pending");
      assert(await visible(desktop, id));
      await attention.upsert("other", "snapshot", { title: "Unrelated notification" });
      await waitFor("snapshot", () => evaluate(window, id, () => document.body.innerText.includes("Unrelated notification")));
      assert(!(await visible(phone, id)));
      assert.equal(await evaluate(phone, id, () => document.querySelector('nav[aria-label="Attention views"] button').textContent), "Pending (1)");
      await evaluate(phone, id, () => document.querySelector("[data-show-draft]").click());
      assert(await visible(phone, id));
      assert(await evaluate(phone, id, card => card.innerText.includes("No acknowledgement")));
      assert.equal(await evaluate(phone, id, card => card.querySelector("[data-message-input]").textContent), "continue");
      assert.equal(pending.length, 0, "Showing the draft never resends it");
      await evaluate(phone, id, card => {
        const field = card.querySelector("[data-message-input]");
        field.textContent = "edited after disconnect";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        const send = card.querySelector('[data-codex-message] button[type="submit"]');
        if (!send.disabled) throw Error("Unconfirmed message can be replayed");
      });
      const check = () => evaluate(phone, id, () => document.querySelector("#check-delivery").click());
      receipts.get = () => ({ state: "rejected", error: "Codex refused the turn" });
      await check();
      await waitFor("late rejection restores editing", () => evaluate(phone, id, card => !card.hidden &&
        card.innerText.includes("Codex refused the turn") && !card.querySelector('[data-codex-message] button[type="submit"]').disabled));
      assert.equal(await evaluate(phone, id, card => card.querySelector("[data-message-input]").textContent), "edited after disconnect");

      await evaluate(phone, id, card => card.querySelector('[data-codex-message] button[type="submit"]').click());
      await waitFor("edited send", () => pending.length === 1);
      const edited = pending.shift();
      assert.equal(edited.text, "edited after disconnect");
      edited.reject(new Error("Lost reply"));
      await waitFor("hidden again", async () => !(await visible(phone, id)));
      // Older hosts can confirm a message without moving its card to Done.
      receipts.get = () => ({ state: "succeeded", result: { sessionId: "fixture", turnId: "turn", delivery: "started" } });
      await check();
      await waitFor("late confirmation", async () => attention.get("codex", id).state === "done" &&
        await evaluate(phone, id, card => card.hidden && !document.querySelector("[data-show-draft]") &&
          !card.querySelector("[data-message-input]").textContent));
      assert.equal(pending.length, 0, "Checking a receipt never resends the message");
    }
  }
  console.log("PASS: confirmed sends move to Done on both clients, unconfirmed drafts hide locally and can be restored.");
}
run().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) { phone?.destroy(); web?.close(); app.exit(code); }
