// Deterministic local provider and private profile. Never use existing threads or credentials.
const { randomUUID } = require("crypto");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { execFileSync } = require("child_process");
const assert = require("assert").strict;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(label, test, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await sleep(100); }
  throw Error("Timeout: " + label);
}
async function fixture() {
  const exe = process.env.CODEX_CLI;
  assert(process.platform === "win32" && exe && path.isAbsolute(exe) && fs.existsSync(exe), "Set CODEX_CLI to an installed Windows extension runtime");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tray-pilot-"));
  console.log("Pilot evidence", root);
  const home = path.join(root, "home"), cwd = path.join(root, "project");
  fs.mkdirSync(home); fs.mkdirSync(cwd);
  const pipe = "tray-codex-pilot-" + randomUUID().replaceAll("-", "");
  const env = { ...process.env, CODEX_HOME: home, TRAY_PLATFORM_ATTENTION_URL: "http://127.0.0.1:1",
    TRAY_CODEX_PILOT_PIPE: pipe, TRAY_PLATFORM_USER_DATA: root, TRAY_PLATFORM_PORT: "0", WATCH_MODE: "", BREADITOR_DEV_MODE: "" };
  for (const key of Object.keys(env)) if (/^(OPENAI_|CODEX_(API|THREAD|SESSION)|VSCODE_|ELECTRON_RUN_AS_NODE)/.test(key)) delete env[key];
  const bin = path.join(root, "bin", "TrayCodexPilot", "release");
  execFileSync("dotnet", ["build", path.resolve("integrations/codex/live-pilot/TrayCodexPilot.csproj"), "--artifacts-path", root,
    "-c", "Release", "--nologo"], { windowsHide: true, env });
  const relay = path.join(bin, "TrayCodexPilot.exe");
  fs.writeFileSync(path.join(bin, "pilot.json"), JSON.stringify({ Executable: exe, Home: home, Project: cwd, Pipe: pipe }));
  const requests = [];
  let release, hold = false, tool = false;
  const provider = http.createServer(async (req, res) => {
    let body = ""; for await (const bytes of req) body += bytes;
    if (req.method !== "POST" || !req.url.includes("responses")) { res.writeHead(404); res.end(); return; }
    const input = JSON.parse(body);
    const i = requests.push(input);
    if (hold) { hold = false; await new Promise(r => { release = r; }); }
    let item = { type: "message", id: "msg_" + i, role: "assistant", status: "completed", content: [{ type: "output_text", text: "Fixture acknowledged.", annotations: [] }] };
    if (tool) {
      tool = false;
      const tools = input.tools || [];
      const name = tools.find(t => ["exec_command", "shell_command"].includes(t.name))?.name;
      const args = { [name === "shell_command" ? "command" : "cmd"]: "Write-Output 'pilot'", sandbox_permissions: "require_escalated", justification: "Fixture decline test" };
      item = { id: "fc_" + i, call_id: "call_" + i, status: "completed", ...(name ?
        { type: "function_call", name, arguments: JSON.stringify(args) } :
        { type: "custom_tool_call", namespace: "functions", name: "exec", input: "text(await tools.exec_command(" + JSON.stringify(args) + "));" }) };
    }
    const response = { id: "resp_" + i, object: "response", status: "completed", created_at: 1, output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } };
    const stream = [{ type: "response.created", response: { ...response, output: [], status: "in_progress" } },
      { type: "response.output_item.added", output_index: 0, item }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response }];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(stream.map((event, sequence_number) => "event: " + event.type + "\ndata: " + JSON.stringify({ ...event, sequence_number }) + "\n\n").join(""));
  });
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(path.join(home, "config.toml"), ['model = "gpt-6.1-sol"', 'model_provider = "fixture"', 'approval_policy = "on-request"', 'sandbox_mode = "read-only"',
    '[features]', 'hooks = false', 'code_mode = false', '[analytics]', 'enabled = false', '[model_providers.fixture]', 'name = "Messaging fixture"',
    'base_url = "http://127.0.0.1:' + provider.address().port + '/v1"', 'wire_api = "responses"', 'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0', ""].join("\n"));
  const bundle = path.join(root, "fixture.cjs");
  require("esbuild").buildSync({ stdin: { contents: ["codex-app-server", "codex-ipc", "codex-message-service", "attention-operations", "attention-web", "web-receipts"]
    .map(name => "export * from './src/main/" + name + "';").join("\n"), resolveDir: process.cwd() }, platform: "node", bundle: true, outfile: bundle });
  return { root, home, cwd, pipe, relay, env, exe, api: require(bundle), requests,
    hold() { hold = true; }, tool() { tool = true; }, blocked() { return !!release; },
    release() { release?.(); release = undefined; },
    close() { release?.(); provider.closeAllConnections?.(); provider.close(); } };
}
module.exports = { fixture, sleep, wait };
