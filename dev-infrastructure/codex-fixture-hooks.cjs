const assert = require("assert").strict;
const path = require("path");

// System policy is visible even in a temporary CODEX_HOME. Validate the whole
// fixture before writing trust, and never write entries for another source.
async function trustFixtureHooks(rpc, cwd, installed, recorder) {
  const { data } = await rpc("hooks/list", { cwds: [cwd] });
  const hooks = data.flatMap(entry => entry.hooks).filter(hook =>
    typeof hook.sourcePath === "string" && path.relative(installed.hooksPath, hook.sourcePath) === "");
  const expected = recorder ? ["stop"] : ["postToolUse", "preToolUse", "stop", "userPromptSubmit"];
  assert.deepEqual(hooks.map(hook => hook.eventName).sort(), expected, "Unexpected fixture hooks");
  const definition = recorder || installed;
  const command = process.platform === "win32" ? definition.commandWindows : definition.command;
  for (const hook of hooks) {
    assert.equal(hook.source, "user");
    assert.equal(hook.isManaged, false);
    assert.equal(hook.command, command);
    assert.equal(hook.async, true);
    const event = hook.eventName.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
    assert.equal(hook.key, hook.sourcePath + ":" + event + ":0:0");
  }
  const filePath = path.join(path.dirname(installed.hooksPath), "config.toml");
  for (const hook of hooks) {
    await rpc("config/value/write", { filePath, keyPath: "hooks.state." + JSON.stringify(hook.key) + ".trusted_hash",
      value: hook.currentHash, mergeStrategy: "upsert" });
  }
}
module.exports = { trustFixtureHooks };
