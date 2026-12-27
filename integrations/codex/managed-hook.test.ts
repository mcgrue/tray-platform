import os from "os";
import path from "path";

test("the machine-wide handler only dispatches for the enrolled profile and account", () => {
  const previous = process.env.CODEX_HOME;
  const home = os.userInfo().homedir;
  const codexHome = path.join(home, ".codex");
  const run = jest.fn(async () => undefined);
  const invoke = (account: string, directory: string) => {
    process.env.CODEX_HOME = directory;
    jest.isolateModules(() => {
      jest.doMock("./profile.json", () => ({ home: account, codexHome }), { virtual: true });
      jest.doMock("./attention-hook.cjs", () => ({ run }));
      require("./managed-hook.cjs");
    });
  };
  try {
    invoke(home, path.join(home, "other"));
    invoke(path.join(home, "other"), codexHome);
    expect(run).not.toHaveBeenCalled();
    invoke(home, codexHome);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(process.stdin, expect.objectContaining({
      endpoint: "http://127.0.0.1:" + (process.platform === "win32" ? 22222 : 22324),
      stateDirectory: path.join(codexHome, "tray-platform", "question-state"),
      completionStateDirectory: path.join(codexHome, "tray-platform", "completion-state"),
    }));
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});
