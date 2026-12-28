import http from "http";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { AttentionService } from "./attention-service";
import { createAttentionWeb, validateWebConfig } from "./attention-web";
import { CodexDrafts } from "./codex-drafts";

const origin = "https://tray.example";
const config = { origin, allowedUsers: ["owner", "viewer"] };

test("a shared inbox requires an explicit, allowed draft owner", () => {
  expect(() => validateWebConfig({ ...config, draftUser: "stranger" })).toThrow(/allowed/);
});

test.each([undefined, "owner"])("draft access is distinct from general inbox access (owner %s)", async draftUser => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tray-draft-api-"));
  const drafts = new CodexDrafts(path.join(dir, "drafts.json"));
  const attention = new AttentionService(path.join(dir, "inbox.json"));
  await drafts.initialize(); await attention.initialize();
  const web = createAttentionWeb({ config: validateWebConfig({ ...config, draftUser }), attention, assets: dir,
    codex: { drafts, instances: { onChanged: () => () => {} } } as any,
    receipts: {} as any, push: {} as any, operations: {} as any });
  try {
    await new Promise<void>(resolve => web.server.listen(0, "127.0.0.1", resolve));
    const port = (web.server.address() as { port: number }).port;
    const request = (user: string, endpoint: string, token?: string) => new Promise<{status: number; body: any}>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port, method: token ? "POST" : "GET", path: "/api/" + endpoint,
        headers: { Host: "tray.example", Origin: origin, "Tailscale-User-Login": user, "Content-Type": "application/json",
          "X-Tray-CSRF": token || "" } }, res => {
        let text = "";
        res.on("data", chunk => text += chunk);
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
      });
      req.on("error", reject);
      req.end(token && JSON.stringify({ key: "inbox:test", value: { text: "private note", attachments: false }, base: null }));
    });
    const owner = (await request("owner", "session")).body;
    const viewer = (await request("viewer", "session")).body;
    expect(owner.draftSync).toBe(!!draftUser);
    expect(viewer.draftSync).toBe(false);
    expect((await request("owner", "codex-drafts", "invalid")).status).toBe(403);
    expect((await request("owner", "codex-drafts", owner.csrf)).status).toBe(draftUser ? 200 : 404);
    expect((await request("viewer", "codex-drafts", viewer.csrf)).status).toBe(404);
    expect((await request("viewer", "codex-drafts")).status).toBe(404);
    expect((await request("owner", "codex-drafts")).status).toBe(draftUser ? 200 : 404);
    expect(JSON.stringify(await request("viewer", "attention"))).not.toContain("private note");
    expect(drafts.list()).toHaveLength(draftUser ? 1 : 0);
  } finally {
    const closed = new Promise<void>(resolve => web.server.once("close", resolve));
    web.close(); await closed; attention.close();
  }
});
