import { ChildProcess, execFile } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { randomBytes } from "crypto";
import { AttentionService } from "./attention-service";

type Host = "Windows" | "Ubuntu";
export type Check = "versions" | "check" | "repair";
export interface HookReport { versions: string; problems: string[]; }
export interface HookProbe {
  hosts(): Promise<Host[]>;
  run(host: Host, action: Check): Promise<HookReport>;
  close(): void;
}
const source = "tray-hook-health";
const interval = 5 * 60 * 1000;
const userDir = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "tray-platform");
const wsl = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "wsl.exe");

// No project paths, commands from hook metadata or shell-interpolated inputs.
export class DesktopHookProbe implements HookProbe {
  private children = new Set<ChildProcess>();
  private closed = false;

  async hosts(): Promise<Host[]> {
    const exists = async (file: string) => {
      try { await fs.access(file); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    };
    const result: Host[] = [];
    if (await exists(userDir) || await exists(path.join(process.env.ProgramData || "C:\\ProgramData", "OpenAI", "Codex", "tray-platform")))
      result.push("Windows");
    if (await exists(path.join(userDir, "monitor-ubuntu"))) result.push("Ubuntu");
    return result;
  }

  private invoke(exe: string, args: string[], input = ""): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error("Closed"));
      const child = execFile(exe, args, { windowsHide: true, timeout: input ? 65000 : 6000, maxBuffer: 65536,
        encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }, (error, stdout) => {
        this.children.delete(child);
        if (error) reject(new Error("Probe failed"));
        else resolve(stdout);
      });
      this.children.add(child);
      child.stdin?.on("error", () => { /* execFile reports worker failure */ });
      child.stdin?.end(input);
    });
  }

  async run(host: Host, action: Check): Promise<HookReport> {
    if (host === "Ubuntu") {
      // A stopped distro must not be started just for monitoring.
      const running = (await this.invoke(wsl, ["--list", "--running", "--quiet"])).replace(/[\0\uFEFF]/g, "");
      if (!running.split(/\r?\n/).some(line => line.trim() === "Ubuntu"))
        return { versions: "offline", problems: ["Ubuntu is stopped. Hook health is unknown."] };
    }
    const script = await fs.readFile(path.join(__dirname, "hook-probe.cjs"), "utf8");
    const input = script + "\n" + [
      "delete process.env.ELECTRON_RUN_AS_NODE;",
      "(async () => {",
      "const versions = JSON.stringify(runtimes().map(b => [b.label, fs.statSync(b.exe).mtimeMs]));",
      action === "versions" ? "const problems = [];" : "const problems = await inspect(expectedScripts, {repair: " + (action === "repair") + "});",
      "process.stdout.write(JSON.stringify({versions, problems}));",
      "})().catch(() => { process.exitCode = 1; });",
    ].join("\n");
    const output = host === "Windows" ? await this.invoke(process.execPath, ["-"], input)
      : await this.invoke(wsl, ["-d", "Ubuntu", "--cd", "~", "--exec", "/etc/codex/tray-platform/node", "-"], input);
    const result = JSON.parse(output);
    if (typeof result?.versions !== "string" || !Array.isArray(result.problems) ||
        !result.problems.every((p: unknown) => typeof p === "string")) throw new Error("Invalid report");
    return result;
  }
  close() {
    this.closed = true;
    for (const child of this.children) child.kill();
  }
}

export class HookHealthMonitor {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<string[]>;
  private closed = false;
  private last = new Map<Host, { at: number; versions: string }>();
  constructor(private attention: Pick<AttentionService, "list" | "setState" | "upsert">,
    private probe: HookProbe = new DesktopHookProbe(), private now = Date.now) {}

  start() {
    if (this.timer || this.closed) return;
    const poll = () => { void this.check("versions").catch(() => console.error("Unable to publish Codex hook health")); };
    this.timer = setInterval(poll, 30000);
    this.timer.unref?.();
    poll();
  }
  check(action: Check = "check"): Promise<string[]> {
    if (this.closed) return Promise.resolve([]);
    if (this.pending) {
      if (action !== "versions") return this.pending.then(() => this.check(action));
      return this.pending;
    }
    this.pending = this.scan(action).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async scan(action: Check) {
    const hosts = await this.probe.hosts();
    const summaries: string[] = [];
    // Keep monitoring a previously enrolled host if its installation disappears.
    const watched = new Set<Host>([...hosts, ...this.last.keys()]);
    for (const host of watched) {
      if (this.closed) break;
      const last = this.last.get(host);
      let report: HookReport;
      try {
        const due = !last || this.now() - last.at >= interval || this.now() < last.at;
        if (action === "versions" && !due) {
          const current = await this.probe.run(host, "versions");
          if (current.versions === last.versions) continue;
        }
        report = await this.probe.run(host, action === "repair" ? action : "check");
      } catch { report = { versions: "unavailable", problems: ["Cannot verify the Codex runtime or installed hook files."] }; }
      if (this.closed) break;
      await this.publish(host, report.problems);
      this.last.set(host, { at: this.now(), versions: report.versions });
      summaries.push(host + " — " + (report.problems.join("\n") || "All four hooks healthy"));
    }
    return summaries;
  }

  private async publish(host: Host, problems: string[]) {
    const active = this.attention.list().items.find(i => i.source === source && i.project === host && i.state === "pending");
    if (!problems.length) {
      if (active) await this.attention.setState(source, active.id, "done");
      return;
    }
    const description = problems.join("\n").slice(0, 16000) +
      "\n\nOpen the Tray Platform menu on the desktop to recheck or restore verified user hooks. " +
      "For a managed policy problem, run the managed installer. Reload existing Codex windows after repair.";
    if (active?.description === description) return;
    // Keep one durable item per incident. New IDs make subsequent failures eligible for push.
    await this.attention.upsert(source, active?.id || randomBytes(16).toString("hex"), {
      project: host, title: "Codex hooks need attention on " + host, description, sound: "fail",
    });
  }

  close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.probe.close();
  }
}
