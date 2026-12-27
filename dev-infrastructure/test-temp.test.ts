import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tray-lifecycle-"));
  const env = { ...process.env, TMPDIR: root, TEMP: root, TMP: root, TRAY_KEEP_TEST_ARTIFACTS: "0" };
  return { root, env };
}

test("a failed Jest suite keeps its evidence while a passing suite removes only its own files", () => {
  const { root, env } = fixture();
  const config = { rootDir: root, testEnvironment: require.resolve("./jest-environment.cjs"), transform: {} };
  for (const name of ["pass", "fail"]) {
    fs.writeFileSync(path.join(root, name + ".test.js"), `
      test("fixture", () => {
        const fs = require("fs"), tmp = require("os").tmpdir(), path = require("path");
        fs.writeFileSync(path.join(__dirname, "${name}.path"), tmp);
        fs.writeFileSync(path.join(tmp, "evidence"), "${name}");
        expect(tmp).toBe(process.env.TEMP);
        expect("${name}").toBe("pass");
      });`);
  }
  const result = spawnSync(process.execPath, [require.resolve("jest/bin/jest"), "--runInBand", "--config", JSON.stringify(config)],
    { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  expect(result.status).toBe(1);
  const output = (name: string) => fs.readFileSync(path.join(root, name + ".path"), "utf8");
  expect(fs.existsSync(output("pass"))).toBe(false);
  expect(fs.readFileSync(path.join(output("fail"), "evidence"), "utf8")).toBe("fail");
  expect(result.stderr).toContain(output("fail"));
}, 35000);

test.each([[0, false], [1, false], [0, true]] as const)("smoke exit %i, keep %s", (code, keep) => {
  const { root, env } = fixture();
  const file = path.join(root, "smoke.cjs");
  const sibling = path.join(root, "tray-smoke-sibling");
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(sibling, "untouched"), "safe");
  fs.writeFileSync(file, `
    require(${JSON.stringify(require.resolve("./smoke-run.cjs"))}).supervise(__filename);
    const fs = require("fs"), tmp = require("os").tmpdir(), path = require("path");
    const evidence = path.join(tmp, "evidence");
    if (process.argv[2] === "restart") {
      require("assert").strictEqual(fs.readFileSync(evidence, "utf8"), "saved");
    } else {
      fs.writeFileSync(path.join(__dirname, "output.path"), tmp);
      fs.writeFileSync(evidence, "saved", { mode: 0o444 });
      fs.symlinkSync(path.join(__dirname, "tray-smoke-sibling"), path.join(tmp, "link"), "junction");
      require("child_process").execFileSync(process.execPath, [__filename, "restart"], { windowsHide: true });
      process.exit(Number(process.argv[2]));
    }`);
  const result = spawnSync(process.execPath, [file, String(code)], {
    env: { ...env, TRAY_KEEP_TEST_ARTIFACTS: keep ? "1" : "0" }, encoding: "utf8", windowsHide: true, timeout: 15000,
  });
  expect(result.status).toBe(code);
  const output = fs.readFileSync(path.join(root, "output.path"), "utf8");
  expect(path.dirname(output)).toBe(root);
  expect(fs.existsSync(output)).toBe(keep || code !== 0);
  if (keep || code !== 0) {
    expect(result.stderr).toContain(output);
    expect(fs.readFileSync(path.join(output, "evidence"), "utf8")).toBe("saved");
  }
  expect(fs.readFileSync(path.join(sibling, "untouched"), "utf8")).toBe("safe");
}, 20000);
