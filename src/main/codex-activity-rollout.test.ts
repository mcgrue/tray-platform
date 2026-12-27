import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { CodexInstance } from "../shared/codex-instances";
import { CodexActivity } from "./codex-activity";
import { CodexTurnOwner } from "./workspace-file-updates";

const now = 200000;
const timestamp = (time: number) => new Date(time).toISOString();
const event = (type: string, time = now, turn_id = "turn") =>
  JSON.stringify({ type: "event_msg", timestamp: timestamp(time), payload: { type, turn_id } });
const meta = (id = "thread") => JSON.stringify({ type: "session_meta", payload: { id } });

async function fixture() {
  const codexHome = await fs.mkdtemp(path.join(os.tmpdir(), "tray-activity-"));
  await fs.mkdir(path.join(codexHome, "sessions"));
  const owner: CodexTurnOwner = { threadId: "thread", turnId: "turn", processIdentity: "pid:42:process",
    firstObservedAt: 2000, lastObservedAt: 3000, rolloutPath: path.join(codexHome, "sessions", "fixture.jsonl") };
  const instance: CodexInstance = { codexPid: 42, codexStartedAt: timestamp(1000), vscodePid: 2,
    vscodeStartedAt: timestamp(500), vscodeMainPid: 3 };
  const setup = { running: true, status: undefined as any };
  const activity = new CodexActivity({ codexHome, now: () => now, readOwners: async () => [owner],
    verifyProcesses: async () => setup.running,
    createClient: notify => ({
      connect: async () => { if (!setup.status) throw Error("no IPC"); }, close() {},
      request: async method => ({ type: "response", requestId: "id", method, resultType: "success", handledByClientId: "owner" }),
      followThread: (id, source, following) => {
        if (following) notify({ type: "broadcast", method: "thread-stream-state-changed", version: 11, sourceClientId: source,
          params: { hostId: "local", conversationId: id,
            change: { type: "snapshot", conversationState: { id, threadRuntimeStatus: setup.status } } } });
      },
    }) });
  const read = async (...lines: string[]) => {
    await fs.writeFile(owner.rolloutPath, lines.join("\n") + "\n");
    await activity.enrich([instance]);
    return instance.activity;
  };
  return { activity, owner, instance, read, setup, codexHome };
}

test("without the router, exact lifecycle records distinguish active, stale, completed and interrupted turns", async () => {
  const f = await fixture();
  try {
    expect(await f.read(meta(), event("task_started"))).toBe("working");
    const large = JSON.stringify({ type: "response_item", payload: { output: "x".repeat(300000) } });
    expect(await f.read(meta(), large, event("item_completed"), JSON.stringify({ type: "token_usage_record",
      payload: { turn_id: "turn" } }))).toBe("working");
    expect(await f.read(meta(), event("task_started", 4000))).toBe("unknown");
    expect(await f.read(meta(), event("task_complete", 5000))).toBe("idle");
    expect(await f.read(meta(), event("turn_aborted", 5000))).toBe("idle");
    expect(f.instance.activityReason).toBeUndefined();
    expect(f.instance.activityLastKnownAt).toBe(now);
  } finally { f.activity.close(); }
});

test("a mismatched, incomplete, future, unrelated or out-of-root record never establishes idle", async () => {
  const f = await fixture();
  try {
    expect(await f.read(meta("other"), event("task_complete"))).toBe("unknown");
    expect(await f.read(meta(), event("task_complete"), event("task_started", now, "new"))).toBe("unknown");
    expect(await f.read(meta(), event("task_complete"), JSON.stringify({ type: "event_msg",
      payload: { type: "user_message" } }))).toBe("unknown");
    expect(await f.read(meta(), JSON.stringify({ type: "event_msg", timestamp: timestamp(now),
      payload: { type: "item_completed", thread_id: "another", turn_id: "turn" } }))).toBe("unknown");
    expect(await f.read(meta(), event("task_complete", 1000))).toBe("unknown");
    expect(await f.read(meta(), event("task_complete"), '{"type":"event_msg"')).toBe("unknown");
    expect(await f.read(meta(), event("task_complete", now + 1))).toBe("unknown");
    expect(await f.read(meta(), JSON.stringify({ type: "response_item", payload: { type: "task_complete", turn_id: "turn" } }))).toBe("unknown");
    f.owner.rolloutPath = path.join(f.codexHome, "outside.jsonl");
    expect(await f.read(meta(), event("task_complete"))).toBe("unknown");
    expect(f.instance.activityReason).toBe("connection-unavailable");
    expect(JSON.stringify(f.instance)).not.toContain(f.codexHome);
  } finally { f.activity.close(); }
});

test("native waiting and unsupported states take precedence, and process verification still applies", async () => {
  const f = await fixture();
  try {
    f.setup.status = { type: "active", activeFlags: ["waitingOnApproval"] };
    expect(await f.read(meta(), event("task_complete"))).toBe("waiting");
    f.setup.status = { type: "systemError" };
    expect(await f.read(meta(), event("task_complete"))).toBe("unknown");
    expect(f.instance.activityReason).toBe("state-unavailable");
    f.setup.status = undefined; f.setup.running = false;
    expect(await f.read(meta(), event("task_complete"))).toBe("unknown");
    expect(f.instance.activityReason).toBe("process-unavailable");
  } finally { f.activity.close(); }
});
