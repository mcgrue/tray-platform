import path from "path";
const { trustFixtureHooks } = require("./codex-fixture-hooks.cjs");

const installed = { hooksPath: path.resolve("fixture/home/hooks.json"), command: "fixture", commandWindows: "fixture" };
function fixtureHooks() {
  return ["preToolUse", "postToolUse", "userPromptSubmit", "stop"].map(eventName => ({
    eventName, source: "user", isManaged: false, sourcePath: installed.hooksPath, command: "fixture", async: true,
    key: installed.hooksPath + ":" + eventName.replace(/[A-Z]/g, c => "_" + c.toLowerCase()) + ":0:0",
    currentHash: "hash-" + eventName,
  }));
}
function inventory(hooks: ReturnType<typeof fixtureHooks>) {
  const system = fixtureHooks().map(h => ({ ...h, source: "system", isManaged: true, sourcePath: path.resolve("system/hooks.json") }));
  const writes: { keyPath: string; filePath: string; value: string }[] = [];
  const rpc = async (method: string, params: any) => {
    if (method === "hooks/list") return { data: [{ hooks: [...system, ...hooks] }] };
    expect(method).toBe("config/value/write");
    writes.push(params);
  };
  return { rpc, writes };
}

test("system hooks never count toward fixture assertions or receive trust writes", async () => {
  const hooks = fixtureHooks();
  const { rpc, writes } = inventory(hooks);
  await trustFixtureHooks(rpc, ".", installed);
  expect(writes).toEqual(hooks.map(h => ({
    filePath: path.resolve("fixture/home/config.toml"), keyPath: "hooks.state." + JSON.stringify(h.key) + ".trusted_hash",
    value: h.currentHash, mergeStrategy: "upsert",
  })));
});

test("a missing, duplicate or altered fixture hook fails before any trust write", async () => {
  const hooks = fixtureHooks();
  const firstThree = hooks.slice(0, 3);
  for (const candidates of [firstThree, [...firstThree, hooks[0]], [...firstThree, { ...hooks[3], command: "unexpected" }],
    [...firstThree, { ...hooks[3], key: "other:stop:0:0" }]]) {
    const { rpc, writes } = inventory(candidates);
    await expect(trustFixtureHooks(rpc, ".", installed)).rejects.toThrow();
    expect(writes).toHaveLength(0);
  }
});
