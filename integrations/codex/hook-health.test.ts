import fs from "fs";
import path from "path";
import os from "os";
const h = require("./hook-health.cjs");
const { migrate } = require("./install-managed.cjs");
const node = process.execPath;
function inventory(managed = false) {
  const file = managed ? h.managedFile : h.userFile;
  return (managed ? h.managedDefinitions() : h.userDefinitions(node)).map(({ event, matcher, handler }: any) => ({
    key: file + ":" + event.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase() + ":0:0",
    eventName: event[0].toLowerCase() + event.slice(1), sourcePath: file, source: managed ? "system" : "user",
    handlerType: "command", command: process.platform === "win32" ? handler.command_windows : handler.command,
    async: true, enabled: true, isManaged: managed, matcher, statusMessage: handler.statusMessage, timeoutSec: 5,
    trustStatus: managed ? "managed" : "trusted", currentHash: "sha256:" + "a".repeat(64),
  }));
}

test("requires four enabled, exact, policy-managed hooks before migration", () => {
  const hooks = inventory(true);
  expect(h.assess(hooks, true).problems).toEqual([]);
  expect(h.assess(inventory(), true).problems).toHaveLength(4);
  expect(h.assess(hooks.concat(inventory()), true).problems.length).toBeGreaterThan(0);
  expect(h.assess(hooks.concat(inventory()), true, undefined, true).problems).toEqual([]);
  expect(h.assess(hooks.slice(1), true).problems).toEqual(["PreToolUse missing"]);
  hooks[0].enabled = false;
  expect(h.assess(hooks, true).problems).toEqual(["PreToolUse disabled"]);
});

test("repair is restricted to matching untrusted hooks and refuses ambiguous or changed definitions", () => {
  const hooks = inventory();
  hooks[0].trustStatus = "untrusted";
  expect(h.assess(hooks, false, node).repair).toEqual([hooks[0]]);
  for (const change of [{ enabled: false }, { trustStatus: "modified" }, { async: false }, { matcher: ".*" },
    { sourcePath: "project" }, { command: "echo surprise" }, { key: "different" }, { timeoutSec: 6 }, { currentHash: "bad" }]) {
    expect(h.assess([{ ...hooks[0], ...change }, ...hooks.slice(1)], false, node).repair).toEqual([]);
  }
  expect(h.assess(hooks.concat(hooks[1]), false, node).repair).toEqual([]);
});

test("installation preserves other registrations, refuses collisions and is idempotent", () => {
  const original = { description: "keep", hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] } };
  const definitions = h.managedDefinitions();
  const system = migrate(original, definitions, true);
  expect(system.hooks.Stop[0]).toEqual(original.hooks.Stop[0]);
  expect(migrate(system, definitions, true)).toEqual(system);
  expect(migrate(system, definitions, false)).toEqual(original);
  system.hooks.Stop[1].hooks[0].command += " unexpected";
  expect(() => migrate(system, h.managedDefinitions(), false)).toThrow("conflicting");
});

test("script fingerprints detect replacement but ignore checkout line endings", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tray-hook-digest-"));
  for (const name of h.files) fs.writeFileSync(path.join(dir, name), "ok\r\n");
  const expected = h.hashes(dir);
  fs.writeFileSync(path.join(dir, h.files[0]), "ok\n");
  expect(h.hashes(dir)).toEqual(expected);
  fs.writeFileSync(path.join(dir, h.files[0]), "changed");
  expect(h.hashes(dir)).not.toEqual(expected);
});
