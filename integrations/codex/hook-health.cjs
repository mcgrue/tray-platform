// Standalone so the desktop can run the same checks inside WSL over stdin.
// Only use the fixed installation locations. Never execute a command from hooks/list.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { createHash } = require("crypto");
const { spawn } = require("child_process");
const { createInterface } = require("readline");
const { isDeepStrictEqual } = require("util");
const windows = process.platform === "win32";
const home = os.userInfo().homedir;
const codexHome = path.resolve(process.env.CODEX_HOME || path.join(home, ".codex"));
const system = windows ? path.join(process.env.ProgramData || "C:\\ProgramData", "OpenAI", "Codex") : "/etc/codex";
const managedDir = path.join(system, "tray-platform");
const userDir = path.join(codexHome, "tray-platform");
const managedFile = path.join(system, "hooks.json");
const userFile = path.join(codexHome, "hooks.json");
const nodeName = windows ? "node.exe" : "node";
const scripts = ["attention-hook.cjs", "attention-images.cjs", "attention-answers.cjs", "attention-completion-dismissal.cjs"];
const files = [...scripts, "managed-hook.cjs"];
const profile = { home, codexHome };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const read = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const scriptHash = file => digest(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
const hashes = directory => Object.fromEntries(files.map(name => [name, scriptHash(path.join(directory, name))]));
const events = {
  PreToolUse: ["^request_user_input(_async)?$", "Notifying Tray Platform"],
  PostToolUse: ["^request_user_input$", "Dismissing answered questions"],
  UserPromptSubmit: [undefined, "Dismissing answered questions"],
  Stop: [undefined, "Notifying Tray Platform of completion"],
};
function definitions(node, bridge) {
  const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
  const ps = value => "'" + value.replace(/'/g, "''") + "'";
  return Object.entries(events).map(([event, [matcher, statusMessage]]) => ({
    event, matcher, handler: { type: "command", command: quote(node) + " " + quote(bridge),
      command_windows: "& " + ps(node) + " " + ps(bridge), async: true, timeout: 5, statusMessage },
  }));
}
const managedDefinitions = () => definitions(path.join(managedDir, nodeName), path.join(managedDir, "managed-hook.cjs"));
const userDefinitions = node => definitions(node, path.join(userDir, "attention-hook.cjs"));
const commandOf = handler => windows ? handler.command_windows : handler.command;
const same = (a, b) => path.relative(a, b) === "";
const trayCommand = command => typeof command === "string" && /[\\/]tray-platform[\\/](?:managed|attention)-hook\.cjs/i.test(command);

function directories(parent, pattern) {
  try { return fs.readdirSync(parent, { withFileTypes: true }).filter(d => d.isDirectory() && pattern.test(d.name)).map(d => d.name).sort(); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}
function runtimes() {
  const candidates = [];
  const extensions = path.join(home, windows ? ".vscode" : ".vscode-server", "extensions");
  const platform = (windows ? "win32" : "linux") + "-" + process.arch;
  const arch = process.arch === "x64" ? "x86_64" : "aarch64";
  for (const name of directories(extensions, /^openai\.chatgpt-[0-9.]+-(?:win32|linux)-(?:x64|arm64)$/i)) {
    if (name.endsWith(platform)) candidates.push({ label: name.slice(7), exe: path.join(extensions, name, "bin",
      (windows ? "windows-" : "linux-") + arch, windows ? "codex.exe" : "codex") });
  }
  if (windows) {
    const bins = path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "OpenAI", "Codex", "bin");
    for (const name of directories(bins, /^[a-f0-9]{16}$/i)) {
      candidates.push({ label: "Desktop " + name.slice(0, 8), exe: path.join(bins, name, "codex.exe") });
    }
  }
  return candidates.filter(item => fs.existsSync(item.exe));
}

// No threads or turns. Each runtime gets one short-lived stdio connection.
async function withRuntime(exe, task) {
  const child = spawn(exe, ["app-server", "--stdio"], { cwd: home, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  let id = 0, pending, failed;
  const stop = () => {
    failed = new Error("Codex probe unavailable");
    if (pending) pending.reject(failed);
    child.kill();
  };
  const timer = setTimeout(stop, 12000);
  child.on("error", stop);
  child.on("exit", () => { if (pending) stop(); });
  child.stdin.on("error", stop);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    if (!pending || response.id !== id || response.method) return;
    const call = pending; pending = undefined;
    if (response.error) call.reject(new Error("Codex RPC failed"));
    else call.resolve(response.result);
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    if (failed || child.exitCode !== null) return reject(new Error("Codex probe closed"));
    pending = { resolve, reject };
    child.stdin.write(JSON.stringify({ id: ++id, method, params }) + "\n");
  });
  try {
    await rpc("initialize", { clientInfo: { name: "tray_hook_health", version: "1" }, capabilities: { experimentalApi: true } });
    child.stdin.write('{"method":"initialized"}\n');
    return await task(rpc);
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
async function list(rpc) {
  const result = await rpc("hooks/list", { cwds: [home] });
  if (result.data.length !== 1 || result.data[0].errors?.length || !Array.isArray(result.data[0].hooks)) throw new Error("Invalid hook inventory");
  return result.data[0].hooks.filter(h => trayCommand(h.command));
}
function assess(hooks, managed, node, migrating = false) {
  const problems = [], repair = [];
  const target = managed ? managedFile : userFile;
  const candidates = migrating ? hooks.filter(h => same(h.sourcePath, managedFile)) : hooks;
  const expected = managed ? managedDefinitions() : userDefinitions(node);
  for (const { event, matcher, handler } of expected) {
    const found = candidates.filter(h => h.eventName === event[0].toLowerCase() + event.slice(1));
    if (found.length !== 1) { problems.push(event + (found.length ? " duplicated" : " missing")); continue; }
    const h = found[0];
    if (!same(h.sourcePath, target) || h.isManaged !== managed || h.source !== (managed ? "system" : "user") ||
        h.command !== commandOf(handler) || h.handlerType !== "command" || h.async !== true ||
        h.timeoutSec !== 5 || (h.matcher ?? undefined) !== matcher || h.statusMessage !== handler.statusMessage ||
        h.additionalContextLimit != null) {
      problems.push(event + " definition or policy changed");
    } else if (h.enabled !== true) problems.push(event + " disabled");
    else if (h.trustStatus !== (managed ? "managed" : "trusted")) {
      problems.push(event + " needs trust");
      if (!managed && h.trustStatus === "untrusted" && /^sha256:[a-f0-9]{64}$/.test(h.currentHash) &&
          h.key.startsWith(userFile + ":" + event.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase() + ":") &&
          /^[a-z_]+:\d+:\d+$/.test(h.key.slice(userFile.length + 1))) repair.push(h);
    }
  }
  if (candidates.length > expected.length) problems.push("unexpected Tray registrations");
  return { problems, repair: problems.length === repair.length ? repair : [] };
}

function checkFiles(managed, baseline, expected) {
  const directory = managed ? managedDir : userDir;
  const node = managed ? path.join(managedDir, nodeName) : baseline?.node;
  const issues = [];
  for (const name of managed ? files : scripts) {
    try {
      const actual = scriptHash(path.join(directory, name));
      if (actual !== expected[name]) issues.push(name + " changed");
    } catch { issues.push(name + " missing"); }
  }
  if (managed && !isDeepStrictEqual(read(path.join(directory, "profile.json")), profile)) issues.push("profile mismatch");
  if (baseline && (!node || !path.isAbsolute(node) || path.basename(node) !== nodeName ||
      digest(fs.readFileSync(node)) !== baseline.digest)) issues.push("Node runtime changed");
  return issues;
}
// The RPC reports only the effective platform command. Also verify the stored
// definition (including its alternate command) before granting any user trust.
function matchesUserFile(node) {
  const groups = read(userFile).hooks;
  return userDefinitions(node).every(({ event, matcher, handler }) => {
    const matches = groups[event]?.filter(g => g.hooks.some(h => trayCommand(h.command) || trayCommand(h.command_windows)));
    return matches?.length === 1 && isDeepStrictEqual(matches[0], { ...(matcher && { matcher }), hooks: [handler] });
  });
}
async function inspect(expected, { repair = false, migrating = false, baseline: staged } = {}) {
  const builds = runtimes();
  if (!builds.length || builds.length > 12) return ["Cannot determine installed Codex versions"];
  const enrollment = path.join(userDir, "hook-health.json");
  const baseline = staged || (fs.existsSync(enrollment) ? read(enrollment) : undefined);
  const managed = migrating || baseline?.managed === true || fs.existsSync(path.join(managedDir, "profile.json"));
  const node = baseline?.node || (windows ? path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe") : process.execPath);
  if (!managed && windows && !/^[a-z]:\\/i.test(node)) return ["Invalid Node installation path"];
  const problems = checkFiles(managed, baseline, expected);
  if (managed && !baseline) problems.push("Managed installation verification incomplete");
  const inventory = [];
  for (const { label, exe } of builds) {
    try {
      const hooks = await withRuntime(exe, list);
      const status = assess(hooks, managed, node, migrating);
      inventory.push(status);
      if (status.problems.length) problems.push(label + " — " + status.problems.join(", "));
    } catch { problems.push(label + " — Codex inventory unavailable"); }
  }
  if (!repair || managed || !baseline || inventory.length !== builds.length || !inventory[0]?.repair.length ||
      !matchesUserFile(node)) return problems;
  const changes = entries => entries.map(h => ({ keyPath: "hooks.state." + JSON.stringify(h.key) + ".trusted_hash",
    value: h.currentHash, mergeStrategy: "upsert" }));
  const edits = changes(inventory[0].repair);
  if (!inventory.every(i => isDeepStrictEqual(changes(i.repair), edits)) || checkFiles(false, baseline, expected).length) return problems;
  await withRuntime(builds[0].exe, async rpc => {
    const config = await rpc("config/read", { cwd: home, includeLayers: true });
    const layer = config.layers.find(l => l.name.type === "user" && same(l.name.file, path.join(codexHome, "config.toml")));
    const current = assess(await list(rpc), false, node);
    if (!layer?.version || !isDeepStrictEqual(changes(current.repair), edits) || !matchesUserFile(node) ||
        checkFiles(false, baseline, expected).length)
      throw new Error("Hook settings changed during review");
    await rpc("config/batchWrite", { edits, expectedVersion: layer.version, filePath: layer.name.file });
  });
  return inspect(expected);
}
module.exports = { nodeName, userDir, userFile, managedDir, managedFile, codexHome, profile, read, digest,
  definitions, managedDefinitions, userDefinitions, trayCommand, files, hashes, runtimes, inspect, assess, checkFiles };
