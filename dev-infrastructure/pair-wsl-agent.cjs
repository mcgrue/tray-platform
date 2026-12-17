// Pair or revoke a single WSL user service. Credentials travel through stdin only.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

function main() {
  const [distro, agentId, node, action] = process.argv.slice(2);
  if (!distro || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(agentId) || !node?.startsWith("/") ||
      (action && action !== "--revoke")) throw new Error("Usage: node dev-infrastructure/pair-wsl-agent.cjs Ubuntu ubuntu-wsl /absolute/linux/node [--revoke]");
  const userData = process.env.TRAY_PLATFORM_USER_DATA || path.join(process.env.APPDATA, "electron-from-scratch");
  const directory = path.join(userData, "agents", "peers"), peer = path.join(directory, agentId + ".sha256");
  if (action === "--revoke") {
    fs.renameSync(peer, peer + ".revoked-" + crypto.randomUUID()); console.log("Revoked " + agentId); return;
  }
  const { origin, enabled } = JSON.parse(fs.readFileSync(path.join(userData, "web-config.json"), "utf8"));
  if (enabled === false || new URL(origin).protocol !== "https:") throw new Error("Enable the tailnet HTTPS listener first");
  const linux = (args, input) => {
    const result = spawnSync("wsl.exe", ["-d", distro, "--exec", ...args], { encoding: "utf8", input, windowsHide: true });
    if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || "WSL command failed");
    return result.stdout.trim();
  };
  const installer = linux(["wslpath", "-a", path.resolve(__dirname, "../integrations/agents/install-linux.cjs")]);
  const payload = JSON.stringify({ origin, agentId, token: crypto.randomBytes(32).toString("hex") });
  const hash = linux([node, installer, "--configure"], payload);
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Agent failed to confirm its enrollment");
  fs.mkdirSync(directory, { recursive: true });
  if (fs.existsSync(peer)) {
    if (fs.readFileSync(peer, "utf8").trim() !== hash) throw new Error("Peer identity already belongs to another agent");
  } else fs.writeFileSync(peer, hash, { flag: "wx", mode: 0o600 });
  console.log(linux([node, installer], payload));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
