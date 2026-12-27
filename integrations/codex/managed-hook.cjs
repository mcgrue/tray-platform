// System policy is visible to every local account. Only the enrolled user's
// normal profile may post to that user's loopback listener.
const os = require("os");
const path = require("path");
const profile = require("./profile.json");
const home = os.userInfo().homedir;
if (path.relative(profile.home, home) === "" &&
    path.relative(profile.codexHome, process.env.CODEX_HOME || path.join(home, ".codex")) === "") {
  const directory = path.join(profile.codexHome, "tray-platform");
  require("./attention-hook.cjs").run(process.stdin, {
    captureOrigin: process.platform === "win32",
    timeoutMs: process.platform === "win32" ? 3500 : 1500,
    endpoint: process.platform === "win32" ? "http://127.0.0.1:22222" : "http://127.0.0.1:22324",
    stateDirectory: path.join(directory, "question-state"),
    completionStateDirectory: path.join(directory, "completion-state"),
  }).catch(() => process.stderr.write("[tray-platform] Managed notification failed\n"));
}
