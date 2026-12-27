import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { AttentionService } from "./attention-service";
import { HookHealthMonitor, HookProbe } from "./hook-health";
import { WebPushService } from "./web-push-service";

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tray-hook-monitor-"));
  const sounds: string[] = [];
  const attention = new AttentionService(path.join(dir, "attention.json"), { onSound: id => sounds.push(id) });
  await attention.initialize();
  const results = { Windows: { versions: "A", problems: [] as string[] }, Ubuntu: { versions: "B", problems: [] as string[] } };
  const run = jest.fn<ReturnType<HookProbe["run"]>, Parameters<HookProbe["run"]>>(async host => ({ ...results[host] }));
  const probe: HookProbe = { hosts: async () => ["Windows", "Ubuntu"], run, close: jest.fn() };
  let time = 0;
  const monitor = new HookHealthMonitor(attention, probe, () => time);
  return { monitor, attention, sounds, run, probe, results, dir, advance: (ms: number) => { time += ms; } };
}

test("checks both hosts at startup, on version change, at five minutes and on explicit repair", async () => {
  const { monitor, run, results, advance, probe } = await setup();
  monitor.start();
  await monitor.check("versions");
  expect(run.mock.calls).toEqual([["Windows", "check"], ["Ubuntu", "check"]]);
  results.Ubuntu.versions = "new";
  advance(30000);
  await monitor.check("versions");
  expect(run.mock.calls.slice(2)).toEqual([["Windows", "versions"], ["Ubuntu", "versions"], ["Ubuntu", "check"]]);
  advance(270000);
  await monitor.check("versions");
  expect(run.mock.calls.slice(-2)).toEqual([["Windows", "check"], ["Ubuntu", "versions"]]);
  await monitor.check("repair");
  expect(run.mock.calls.slice(-2)).toEqual([["Windows", "repair"], ["Ubuntu", "repair"]]);
  monitor.close();
  expect(probe.close).toHaveBeenCalledTimes(1);
});

test("direct inbox incidents survive restart, deduplicate push, resolve independently and re-alert on regression", async () => {
  const { monitor, attention, sounds, results, probe, dir } = await setup();
  const sender = jest.fn(async () => undefined);
  const push = new WebPushService(path.join(dir, "push.json"), "https://example.ts.net", sender, ["owner"]);
  await push.initialize(attention.list());
  await push.subscribe("owner", { endpoint: "https://fcm.googleapis.com/fcm/send/test",
    keys: { auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  attention.onChanged(snapshot => push.update(snapshot));
  results.Windows.problems = ["Stop disabled"];
  await monitor.check();
  // Finish the initial notification before simulating a later restart and update.
  await push.settled();
  await monitor.check();
  const restarted = new HookHealthMonitor(attention, probe);
  results.Windows.problems = ["Stop missing"];
  await restarted.check();
  await push.settled();
  expect(attention.list().items).toHaveLength(1);
  expect(attention.list().items[0].description).toContain("Stop missing");
  expect(sounds).toEqual(["fail"]);
  expect(sender).toHaveBeenCalledTimes(1);
  results.Windows.problems = [];
  results.Ubuntu.problems = ["Stop missing"];
  await restarted.check();
  await push.settled();
  expect(attention.list().items.find(i => i.project === "Windows")?.state).toBe("done");
  results.Windows.problems = ["PreToolUse disabled"];
  await restarted.check();
  await push.settled();
  expect(attention.list().items.filter(i => i.state === "pending")).toHaveLength(2);
  expect(sender).toHaveBeenCalledTimes(3);
  push.close(); restarted.close(); monitor.close();
});

test("a failed probe creates a safe alert, without disclosing stderr or hiding another host", async () => {
  const { monitor, attention, run } = await setup();
  run.mockRejectedValueOnce(new Error("private detail"));
  await monitor.check();
  expect(attention.list().items[0].description).toMatch(/Cannot verify/);
  expect(JSON.stringify(attention.list())).not.toContain("private detail");
  expect(run).toHaveBeenCalledTimes(2);
  await monitor.check();
  expect(attention.list().items[0].state).toBe("done");
  monitor.close();
});
