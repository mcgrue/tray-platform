const fs = require("fs");
const os = require("os");
const path = require("path");

// Only this freshly allocated root belongs to this suite or smoke. Never sweep
// shared TEMP, accept an arbitrary removal path or follow a fixture symlink.
function createTestTemp(kind, label) {
  const root = fs.mkdtempSync(path.resolve(os.tmpdir(), "tray-" + kind + "-"));
  const keep = process.env.TRAY_KEEP_TEST_ARTIFACTS === "1";
  return {
    env: { TEMP: root, TMP: root, TMPDIR: root },
    finish(passed) {
      if (!passed || keep) {
        console.error("Retained test artifacts for %s in %s", label, root);
        return;
      }
      // Closing Chromium and Git processes can briefly hold files on Windows.
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    },
  };
}
module.exports = { createTestTemp };
