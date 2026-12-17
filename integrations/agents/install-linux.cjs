// Run from the built checkout under the peer's Linux login.
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { install } = require("../codex/install.cjs");

function main() {
  if (process.platform !== "linux") throw new Error("Run the installer on Linux");
  const root = path.join(os.homedir(), ".local/share/tray-platform-agent");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, "config.json");
  const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  const request = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(request.agentId) || !request.origin.startsWith("https://") ||
      new URL(request.origin).origin !== request.origin) throw new Error("Invalid hub or agent ID");
  if (existing && (existing.agentId !== request.agentId || existing.origin !== request.origin)) throw new Error("Existing enrollment belongs to a different hub or agent");
  const config = existing || request;
  if (!/^[a-f0-9]{64}$/.test(config.token)) throw new Error("Invalid agent credential");
  if (!existing) fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600, flag: "wx" });
  if (process.argv.includes("--configure")) {
    process.stdout.write(crypto.createHash("sha256").update(config.token).digest("hex")); return;
  }
  const service = path.join(root, "service.cjs");
  const unitDir = path.join(os.homedir(), ".config/systemd/user");
  const unit = path.join(unitDir, "tray-platform-agent.service");
  const quote = value => {
    if (/[%$\\"\n\r]/.test(value)) throw new Error("Unsupported character in service installation path");
    return '"' + value + '"';
  };
  const content = [
    "# Managed by Tray Platform", "[Unit]", "Description=Tray Platform Codex agent",
    "[Service]", "ExecStart=" + quote(process.execPath) + " " + quote(service) + " " + quote(root),
    "Environment=" + quote("PATH=" + path.dirname(process.execPath) + ":/usr/local/bin:/usr/bin:/bin"),
    ...(process.env.CODEX_HOME ? ["Environment=" + quote("CODEX_HOME=" + process.env.CODEX_HOME)] : []),
    "Restart=on-failure", "RestartSec=5", "UMask=0077", "[Install]", "WantedBy=default.target", "",
  ].join("\n");
  if (fs.existsSync(unit) && !fs.readFileSync(unit, "utf8").startsWith("# Managed by Tray Platform\n")) throw new Error("Existing systemd unit requires review");
  fs.mkdirSync(unitDir, { recursive: true });
  const bytes = fs.readFileSync(path.join(__dirname, "../../dist/agent/service.cjs"));
  const changed = !fs.existsSync(service) || !bytes.equals(fs.readFileSync(service)) || !fs.existsSync(unit) || fs.readFileSync(unit, "utf8") !== content;
  if (changed) {
    const staging = service + "." + crypto.randomUUID();
    fs.writeFileSync(staging, bytes, { flag: "wx", mode: 0o600 }); fs.renameSync(staging, service);
    fs.writeFileSync(unit, content);
  }
  const hooks = install();
  fs.writeFileSync(path.join(path.dirname(hooks.bridgePath), "agent-profile"), "Tray Platform peer hook listener\n", { mode: 0o600 });
  const systemctl = (...args) => execFileSync("systemctl", ["--user", ...args], { stdio: ["ignore", "pipe", "pipe"] });
  systemctl("daemon-reload"); systemctl("enable", "tray-platform-agent");
  systemctl(changed ? "restart" : "start", "tray-platform-agent");
  systemctl("is-active", "tray-platform-agent");
  console.log("Ubuntu agent installed. Review the four Tray Platform hooks in Codex /hooks.");
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
