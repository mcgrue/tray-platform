// Opt-in disposable VS Code window. This launches an extension-test host,
// never a normal user profile. No credentials or live project are required.
require("./smoke-run.cjs").supervise(__filename);
const { fixture, wait, sleep } = require("./codex-pilot-fixture.cjs");
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const assert = require("assert").strict;

async function run() {
  const f = await fixture();
  const code = process.env.TRAY_TEST_CODE_EXE || path.join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe");
  const source = path.resolve(path.dirname(f.exe), "../..");
  assert.equal(JSON.parse(fs.readFileSync(path.join(source, "package.json"))).name, "chatgpt");
  const profile = path.join(f.root, "editor"), extensions = process.env.TRAY_TEST_EXTENSIONS || path.join(f.root, "extensions");
  const driver = path.join(f.root, "driver"), tests = path.join(driver, "test.js");
  fs.mkdirSync(path.join(profile, "User"), { recursive: true });
  fs.mkdirSync(driver);
  if (!process.env.TRAY_TEST_EXTENSIONS) fs.cpSync(source, path.join(extensions, path.basename(source)), { recursive: true });
  else {
    assert(path.resolve(extensions).startsWith(path.join(process.env.TRAY_SMOKE_ORIGINAL_TEMP, "tray-pilot-")));
    assert(fs.existsSync(path.join(extensions, path.basename(source), "out/extension.js")));
  }
  fs.writeFileSync(path.join(profile, "User", "settings.json"), JSON.stringify({
    "chatgpt.cliExecutable": f.relay, "chatgpt.openOnStartup": true, "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false, "update.mode": "none", "telemetry.telemetryLevel": "off",
    "workbench.startupEditor": "none", "window.title": "Tray pilot • disposable VS Code",
  }));
  fs.writeFileSync(path.join(driver, "package.json"), JSON.stringify({ name: "tray-pilot-test", publisher: "tray",
    version: "0.0.1", engines: { vscode: "^1.90.0" }, main: "./extension.js", activationEvents: ["onStartupFinished"] }));
  fs.writeFileSync(path.join(driver, "extension.js"), "exports.activate = () => {};");
  fs.writeFileSync(path.join(f.cwd, "fixture.txt"), "TODO: Reply with one word.");
  fs.writeFileSync(tests, [
    'const vscode = require("vscode"), fs = require("fs"), path = require("path");',
    'const root = path.dirname(__dirname), cwd = path.join(root, "project");',
    'exports.run = async () => {',
    ' if (vscode.workspace.workspaceFolders[0].uri.fsPath.toLowerCase() !== cwd.toLowerCase() || process.env.CODEX_HOME?.toLowerCase() !== path.join(root, "home").toLowerCase()) throw Error("Not isolated");',
    ' const ext = vscode.extensions.getExtension("openai.chatgpt"); if (!ext) throw Error("Missing extension");',
    ' await ext.activate(); await vscode.commands.executeCommand("chatgpt.openSidebar");',
    ' fs.writeFileSync(path.join(root, "activated"), ext.packageJSON.version);',
    ' const limit = Date.now()+60000;',
    ' while (!fs.existsSync(path.join(root,"go")) && Date.now()<limit) await new Promise(r=>setTimeout(r,100));',
    ' if (!fs.existsSync(path.join(root,"go"))) return;',
    ' const fileName = path.join(cwd, "fixture.txt"); await vscode.window.showTextDocument(vscode.Uri.file(fileName));',
    ' await vscode.commands.executeCommand("chatgpt.implementTodo", {fileName, line:0, cwd, comment:"Reply with one word."});',
    ' while (!fs.existsSync(path.join(root,"finish")) && Date.now()<limit) await new Promise(r=>setTimeout(r,100));',
    '};',
  ].join("\n"));
  const output = fs.openSync(path.join(f.root, "editor.log"), "w");
  const launched = spawn(code, ["--user-data-dir", profile, "--extensions-dir", extensions,
    "--extensionDevelopmentPath=" + driver, "--extensionDevelopmentPath=" + path.join(extensions, path.basename(source)),
    "--extensionTestsPath=" + tests,
    "--new-window", "--skip-welcome", "--skip-release-notes", f.cwd],
    { env: f.env, cwd: f.cwd, windowsHide: true, stdio: ["ignore", output, output] });
  fs.closeSync(output);
  const { CodexIpcClient, CodexMessageService } = f.api;
  const client = () => new CodexIpcClient("\\\\.\\pipe\\" + f.pipe, 3000);
  const messages = new CodexMessageService(client);
  try {
    await wait("VS Code activation", () => {
      if (launched.exitCode !== null) throw Error("Test editor exited before activation. Check the disposable profile's logs.");
      return fs.existsSync(path.join(f.root, "activated"));
    }, 45000);
    await wait("extension launched relay", async () => {
      const c = client(); try { await c.connect(); return true; } catch { return false; } finally { c.close(); }
    });
    console.log("VS Code activated relay", fs.readFileSync(path.join(f.root, "activated"), "utf8"));
    fs.writeFileSync(path.join(f.root, "go"), "");
    await wait("extension created a local fixture turn", () => f.requests.length);
    const dir = path.join(f.home, "thread-writer-locks");
    const files = fs.readdirSync(dir).filter(name => /^[a-f0-9-]{36}\.lock$/.test(name));
    assert.equal(files.length, 1);
    const id = files[0].slice(0, -5);
    await wait("owner", () => messages.directAvailable(id));
    await sleep(800);
    f.hold();
    const target = { source: "codex", codexSessionId: id, id: "pilot" };
    const receipt = await messages.send(target, "Pilot follow-up");
    assert.equal(receipt.delivery, "started");
    await wait("pilot follow-up", () => f.blocked() && f.requests.some(r => JSON.stringify(r).includes("Pilot follow-up")));
    const answer = '<send_user_message_question_reply>\n[{"questionItemId":"pilot","question":"Proceed?","answer":"Yes"}]\n</send_user_message_question_reply>';
    const steered = await messages.send(target, answer);
    assert.equal(steered.delivery, "steered");
    assert.equal(steered.turnId, receipt.turnId);
    f.release();
    await wait("pilot active-turn input", () => f.requests.some(r => JSON.stringify(r).includes("send_user_message_question_reply")));
    console.log("PASS extension follow-up and steer", receipt);
    const reader = new f.api.CodexAppServer(f.exe, f.cwd, { env: f.env });
    try {
      const clientId = require("crypto").randomUUID();
      const reply = await reader.request("thread/queue/add", { threadId: id, clientUserMessageId: clientId,
        input: [{ type: "text", text: "Test queued pickup in the running editor." }] });
      assert.equal(reply.queuedSubmission.clientUserMessageId, clientId);
      await wait("VS Code queue pickup", () => f.requests.some(r => JSON.stringify(r).includes("Test queued pickup")));
      const history = await reader.request("thread/turns/list", { threadId: id, sortDirection: "desc", limit: 10, itemsView: "full" });
      const turns = history.data.filter(turn => turn.items.some(item => item.type === "userMessage" && item.clientId === clientId));
      assert.equal(turns.length, 1);
      const replies = history.data.flatMap(t => t.items.filter(i => i.type === "userMessage" &&
        JSON.stringify(i).includes("send_user_message_question_reply")).map(() => t.id));
      assert.deepEqual(replies, [receipt.turnId]);
      assert.notEqual(turns[0].id, receipt.turnId);
      console.log("PASS queue pickup by editor", turns[0].id);
    } finally { reader.close(); }
  } finally {
    fs.writeFileSync(path.join(f.root, "finish"), "");
    messages.close(); f.close();
    if (launched.exitCode === null) await Promise.race([new Promise(resolve => launched.once("exit", resolve)), sleep(4000)]);
    launched.unref();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
