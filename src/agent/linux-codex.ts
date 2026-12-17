import { promises as fs } from "fs";
import { execFileSync } from "child_process";
import path from "path";
import { CodexInstance, CodexInstancesSnapshot, ProcessDescriptor } from "../shared/codex-instances";
import { findCodexProcesses } from "../main/codex-discovery";
import { CodexActivity } from "../main/codex-activity";
import { CodexIpcClient } from "../main/codex-ipc";
import { CodexTurnOwner } from "../main/workspace-file-updates";

export class LinuxCodex {
  private snapshot: CodexInstancesSnapshot = { supported: true, scanning: false, instances: [] };
  private owners: CodexTurnOwner[] = [];
  private hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim());
  private activity: CodexActivity;
  private boot = 0;
  constructor(private home: string) {
    this.activity = new CodexActivity({ streamVersions: [11, 13], readOwners: async () => this.owners,
      createClient: listener => new CodexIpcClient(path.join(home, "ipc", "ipc.sock"), 3000, listener),
      verifyProcesses: rows => this.verify(rows.map(r => ({ pid: r.codexPid, startedAt: r.codexStartedAt }))) });
  }
  list() { return this.snapshot; }
  private async read(pid: number): Promise<ProcessDescriptor> {
    const root = "/proc/" + pid;
    const stat = await fs.readFile(root + "/stat", "utf8");
    const end = stat.lastIndexOf(")"), fields = stat.slice(end + 2).split(" ");
    const executable = await fs.readlink(root + "/exe");
    const name = path.basename(executable);
    return { pid, parentPid: Number(fields[1]), name, startedAt: new Date(this.boot + Number(fields[19]) * 1000 / this.hz).toISOString(),
      ...(name === "codex" ? { executablePath: executable } : {}),
      ...(name === "node" && /\/\.vscode-server(?:-insiders)?\//.test(executable) ? { commandLine: (await fs.readFile(root + "/cmdline", "utf8")).split("\0").includes("--type=extensionHost") ? "--type=extensionHost" : "" } : {}) };
  }
  async processes() {
    if (!this.boot) {
      const match = /^btime (\d+)$/m.exec(await fs.readFile("/proc/stat", "utf8"));
      if (!match || !(this.hz > 0)) throw new Error("Cannot read Linux process start times");
      this.boot = Number(match[1]) * 1000;
    }
    const ids = (await fs.readdir("/proc")).filter(n => /^\d+$/.test(n));
    const rows = await Promise.all(ids.map(id => this.read(Number(id)).catch(() => undefined)));
    return rows.filter((row): row is ProcessDescriptor => !!row);
  }
  async verify(rows: Array<{ pid: number; startedAt: string }>) {
    return (await Promise.all(rows.map(async row => (await this.read(row.pid)).startedAt === row.startedAt))).every(Boolean);
  }
  private async sessions(pid: number) {
    const root = "/proc/" + pid + "/fd";
    const files = await Promise.all((await fs.readdir(root)).map(fd => fs.readlink(root + "/" + fd).catch(() => "")));
    const sessions = [];
    for (const file of new Set(files)) {
      if (!file.startsWith(path.join(this.home, "sessions") + "/") || !/^rollout-.*\.jsonl$/.test(path.basename(file))) continue;
      const handle = await fs.open(file, "r");
      try {
        const buf = Buffer.alloc(65536), { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        const line = buf.subarray(0, bytesRead).toString("utf8").split("\n")[0];
        const meta = JSON.parse(line);
        if (meta.type === "session_meta" && typeof meta.payload?.id === "string" && typeof meta.payload.cwd === "string" &&
            path.isAbsolute(meta.payload.cwd)) sessions.push({ id: meta.payload.id as string, cwd: meta.payload.cwd as string, file });
      } finally { await handle.close(); }
    }
    return sessions;
  }
  private scanning?: Promise<CodexInstancesSnapshot>;
  refresh() {
    if (!this.scanning) this.scanning = this.scan().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }
  private async scan() {
    const instances: CodexInstance[] = [], owners: CodexTurnOwner[] = [];
    for (const { codex, vscode, main } of findCodexProcesses(await this.processes())) {
      const sessions = await this.sessions(codex.pid).catch(() => []);
      const folders = [...new Set(sessions.map(s => s.cwd))];
      const workspace = folders.length === 1 ? folders[0] : undefined;
      instances.push({ codexPid: codex.pid, codexStartedAt: codex.startedAt, vscodePid: vscode.pid, vscodeStartedAt: vscode.startedAt,
        vscodeMainPid: main.pid, title: workspace ? path.basename(workspace) : "VS Code", workspace, workspaceKind: workspace ? "folder" : undefined });
      const now = Date.now();
      for (const s of sessions) owners.push({ processIdentity: "pid:" + codex.pid + ":" + codex.startedAt, threadId: s.id, turnId: "",
        firstObservedAt: now, lastObservedAt: now, rolloutPath: s.file });
    }
    this.owners = owners;
    await this.activity.enrich(instances);
    this.snapshot = { instances, supported: true, scanning: false, scannedAt: Date.now() };
    return this.snapshot;
  }
}
