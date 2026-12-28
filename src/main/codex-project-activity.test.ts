import { CodexActivity } from "./codex-activity";
import { CodexDiscovery } from "./codex-discovery";
import { CodexProjectSessions } from "./codex-project-sessions";
import { CodexInstance } from "../shared/codex-instances";

const startedAt = new Date(1000).toISOString();
const processes = async () => [
  { pid: 1, name: "Code.exe", parentPid: 0, startedAt },
  { pid: 2, name: "codex.exe", parentPid: 1, startedAt, executablePath: "codex.exe" },
  { pid: process.pid, name: "electron.exe", parentPid: 1, startedAt },
  { pid: 3, name: "codex.exe", parentPid: process.pid, startedAt },
];

test("launching Tray inside VS Code does not add a separate instance for each Tray worker", async () => {
  const discovery = new CodexDiscovery({ listProcesses: processes }, { enrich: async () => {}, close() {} });
  try {
    const scan = await discovery.scan();
    expect(scan.instances.map(row => row.codexPid)).toEqual([2]);
  } finally { discovery.close(); }
});

test("owned turns report activity on the exact selected window, including when IPC and execution logs are unavailable", async () => {
  const row: CodexInstance = { codexPid: 2, codexStartedAt: startedAt, vscodePid: 1, vscodeStartedAt: startedAt,
    vscodeMainPid: 1, workspace: process.cwd() };
  const other = { ...row, codexPid: 42 };
  let notify!: (method: string, params: any) => void;
  let exited!: (error: Error) => void;
  let historyFails = false, running = true;
  const projects = new CodexProjectSessions({ processes, createClient: (_exe, _cwd, callbacks) => {
    notify = callbacks.notification; exited = callbacks.exited;
    return { close() {}, request: async method => {
      if (method === "thread/start") return { thread: { id: "session" } };
      if (method !== "turn/start") throw Error("unexpected request");
      notify("turn/started", { threadId: "session", turn: { id: "turn" } });
      return { turn: { id: "turn" } };
    } };
  } });
  const activity = new CodexActivity({ projectActivity: instance => projects.activity(instance),
    readOwners: async () => { if (historyFails) throw Error("unavailable"); return []; },
    verifyProcesses: async () => running,
    createClient: () => { throw Error("no IPC"); } });
  const read = async () => { await activity.enrich([row, other]); return row.activity; };
  try {
    await projects.send(row, "", "test");
    expect(await read()).toBe("working");
    expect(other.activity).toBe("unknown");
    expect(projects.activity({ ...row, codexStartedAt: new Date(2000).toISOString() }).size).toBe(0);
    historyFails = true;
    notify("thread/status/changed", { threadId: "session", status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    expect(await read()).toBe("waiting");
    notify("turn/completed", { threadId: "session", turn: { id: "turn", status: "completed" } });
    expect(await read()).toBe("unknown");
    expect(row.activityReason).toBe("history-unavailable");
    historyFails = false;
    expect(await read()).toBe("idle");
    running = false;
    expect(await read()).toBe("unknown");
    expect(row.activityReason).toBe("process-unavailable");
    running = true;
    exited(new Error("closed"));
    expect(await read()).toBe("unknown");
    expect(row.activityReason).toBe("no-conversations");
  } finally { activity.close(); projects.close(); }
});
