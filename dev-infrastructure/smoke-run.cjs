const { spawnSync } = require("child_process");
const os = require("os");
const { createTestTemp } = require("./test-temp.cjs");

// Electron 19 can emit exit(0) in JS even when app.exit(1) was requested.
// Wait for the real process status and release of its Chromium profile locks.
function supervise(entry) {
  // A restart verifier for the same script shares the original store.
  if (process.env.TRAY_SMOKE_CHILD === entry) return;
  const temp = createTestTemp("smoke", entry);
  try {
    const result = spawnSync(process.execPath, process.argv.slice(1), {
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, ...temp.env, TRAY_SMOKE_CHILD: entry, TRAY_SMOKE_ORIGINAL_TEMP: os.tmpdir() },
    });
    temp.finish(result.status === 0 && !result.error);
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  } catch (error) {
    // Do not leave a headless Electron supervisor waiting on an error dialog.
    console.error("Smoke runner failed in", temp.env.TEMP, error);
    process.exit(1);
  }
}
module.exports = { supervise };
