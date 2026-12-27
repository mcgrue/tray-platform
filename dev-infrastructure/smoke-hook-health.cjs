// Build first. Uses the installed Windows Codex binaries without creating any
// conversations. Trust writes go only to a throwaway CODEX_HOME.
require("./smoke-run.cjs").supervise(__filename);
const { app } = require("electron");
const assert = require("assert").strict;
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tray-hook-smoke-"));
app.setPath("userData", dir);
async function run() {
  await app.whenReady();
  const entry = path.join(dir, "monitor.cjs");
  require("esbuild").buildSync({ entryPoints: [path.resolve("src/main/hook-health.ts")], platform: "node", bundle: true, outfile: entry });
  fs.copyFileSync("dist/main/hook-probe.cjs", path.join(dir, "hook-probe.cjs"));
  const { DesktopHookProbe } = require(entry);
  const probe = new DesktopHookProbe();
  try {
    for (const host of await probe.hosts()) {
      const result = await probe.run(host, "check");
      console.log(host, result.versions, result.problems);
      assert.deepEqual(result.problems, []);
    }
    const production = require("../integrations/codex/hook-health.cjs");
    // A system policy also loads in scratch profiles. Never duplicate it or
    // attempt to modify trust in that case.
    if (fs.existsSync(path.join(production.managedDir, "profile.json"))) return;
    const node = path.join(process.env.ProgramFiles, "nodejs", "node.exe");
    const home = process.env.CODEX_HOME = path.join(dir, "home");
    fs.mkdirSync(home);
    const config = path.join(home, "config.toml");
    const original = '[analytics]\nenabled = false\n';
    fs.writeFileSync(config, original);
    const script = path.resolve("integrations/codex/install.cjs");
    require("child_process").execFileSync(node, [script], { windowsHide: true });
    const bridge = path.join(home, "tray-platform", "attention-hook.cjs");
    const known = fs.readFileSync(bridge);
    const check = async action => (await probe.run("Windows", action)).problems;
    assert((await check("check")).some(message => message.includes("needs trust")));
    fs.appendFileSync(bridge, "\n// fixture drift");
    assert((await check("repair")).some(message => message.includes("changed")));
    assert.equal(fs.readFileSync(config, "utf8"), original);
    fs.writeFileSync(bridge, known);
    assert.deepEqual(await check("repair"), []);
    assert.deepEqual(await check("check"), []);
    const after = fs.readFileSync(config, "utf8");
    assert.equal((after.match(/trusted_hash/g) || []).length, 4);
    assert(after.includes("enabled = false"));
  } finally { probe.close(); }
}
run().then(() => { console.log("PASS", dir); app.exit(0); }, error => { console.error(error); app.exit(1); });
