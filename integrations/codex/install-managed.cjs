// Run as the normal account. Only the platform-specific file installation is elevated.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isDeepStrictEqual } = require("util");
const health = require("./hook-health.cjs");
const { replaceWithBackup } = require("./install.cjs");
const { profile, userDir, userFile, managedFile, managedDir, digest, read } = health;
const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const enrollment = path.join(userDir, "hook-health.json");

function migrate(config, definitions, add) {
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid hook configuration");
  const result = JSON.parse(JSON.stringify(config));
  result.hooks ??= {};
  if (typeof result.hooks !== "object" || Array.isArray(result.hooks)) throw new Error("Invalid hooks");
  for (const { event, handler, matcher } of definitions) {
    const groups = result.hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new Error("Invalid " + event);
    const group = { ...(matcher && { matcher }), hooks: [handler] };
    const others = groups.filter(item => {
      if (!item.hooks.some(h => health.trayCommand(h.command) || health.trayCommand(h.command_windows))) return true;
      if (!isDeepStrictEqual(item, group)) throw new Error("Review conflicting Tray hook for " + event);
      return false;
    });
    if (add) {
      if (groups.length === others.length) groups.push(group);
      else if (groups.length !== others.length + 1) throw new Error("Duplicate " + event);
      result.hooks[event] = groups;
    } else if (groups.length !== others.length) {
      if (others.length) result.hooks[event] = others;
      else delete result.hooks[event];
    }
  }
  return result;
}
function prepare() {
  if (process.getuid?.() === 0) throw new Error("Prepare as the Codex user");
  if (fs.existsSync(userFile)) migrate(read(userFile), health.userDefinitions(process.execPath), false);
  const before = fs.existsSync(managedFile) ? fs.readFileSync(managedFile) : undefined;
  const system = before ? JSON.parse(before.toString("utf8").replace(/^\uFEFF/, "")) : {};
  const config = migrate(system, health.managedDefinitions(), true);
  const existingProfile = path.join(managedDir, "profile.json");
  if (fs.existsSync(existingProfile) && !isDeepStrictEqual(profile, read(existingProfile))) throw new Error("Different managed profile");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tray-managed-hooks-"));
  const manifest = [];
  function stage(name, data) {
    fs.writeFileSync(path.join(directory, name), data, { flag: "wx", mode: 0o600 });
    manifest.push(digest(data) + "  " + name);
  }
  for (const name of health.files) stage(name, fs.readFileSync(path.join(__dirname, name)));
  stage(health.nodeName, fs.readFileSync(process.execPath));
  stage("hooks.json", json(config));
  stage("profile.json", json(profile));
  stage("previous", Buffer.from(before ? digest(before) : "absent"));
  const sums = manifest.join("\n") + "\n";
  fs.writeFileSync(path.join(directory, "SHA256SUMS"), sums, { flag: "wx" });
  return { directory, hash: digest(sums) };
}
async function finish() {
  const node = process.execPath;
  const expected = health.hashes(__dirname);
  const baseline = { managed: true, node, digest: digest(fs.readFileSync(node)) };
  const issues = await health.inspect(expected, { migrating: true, baseline });
  if (issues.length) throw new Error("User registrations retained. " + issues.join("\n"));
  const before = fs.existsSync(userFile) ? fs.readFileSync(userFile) : undefined;
  const original = before ? JSON.parse(before.toString("utf8").replace(/^\uFEFF/, "")) : {};
  const after = migrate(original, health.userDefinitions(node), false);
  fs.mkdirSync(userDir, { recursive: true });
  if (!isDeepStrictEqual(after, original)) {
    if (!before.equals(fs.readFileSync(userFile))) throw new Error("User hooks changed during migration");
    console.log("Previous user hooks:", replaceWithBackup(userFile, json(after)));
  }
  replaceWithBackup(enrollment, json(baseline));
  const verify = await health.inspect(expected);
  if (verify.length) throw new Error(verify.join("\n"));
  console.log("Verified managed hooks for", health.runtimes().map(b => b.label).join(", "));
}
if (require.main === module) {
  (async () => {
    const action = process.argv[2];
    if (action === "prepare") console.log(JSON.stringify(prepare()));
    else if (action === "finish") await finish();
    else if (action === "check") {
      const problems = await health.inspect(health.hashes(__dirname));
      console.log(problems.length ? problems.join("\n") : "All Tray hooks healthy");
      if (problems.length) process.exitCode = 1;
    } else throw new Error("Expected prepare, finish or check");
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { migrate };
