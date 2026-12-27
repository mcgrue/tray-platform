import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { CodexDrafts } from "./codex-drafts";
import { MAX_CODEX_MESSAGE_LENGTH } from "../shared/codex-message";

const key = "inbox:card-a";
const value = { text: "literal <script>\n🍞", attachments: true };
async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tray-drafts-"));
  const file = path.join(dir, "drafts.json");
  const store = new CodexDrafts(file);
  await store.initialize();
  return { file, store };
}

test("drafts survive restart without attachment bytes, paths or turn options", async () => {
  const { file, store } = await fixture();
  const input = { ...value, path: "private", files: ["data"], options: { model: "x" } };
  const { current } = await store.save({ key, base: null, value: input });
  const project = { ...value, instance: "42:now", conversation: "thread-A" };
  await store.save({ key: "project:folder", base: null, value: project });
  const restored = new CodexDrafts(file);
  await restored.initialize();
  expect(restored.list()).toEqual([{ key, value, revision: current!.revision },
    { key: "project:folder", value: project, revision: expect.any(String) }]);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(restored.list());
});

test("concurrent edits are serialized and stale delivery cannot clear a newer draft", async () => {
  const { store, file } = await fixture();
  const listener = jest.fn();
  store.onChanged(listener);
  const [first, other] = await Promise.all([store.save({ key, base: null, value }),
    store.save({ key, base: null, value: { text: "phone", attachments: false } })]);
  expect(first.accepted).toBe(true);
  expect(other).toEqual({ accepted: false, current: first.current });
  const base = first.current!.revision;
  const newer = await store.save({ key, base, value: { text: "revised", attachments: false } });
  expect(await store.save({ key, base, value: null })).toEqual({ accepted: false, current: newer.current });
  expect(listener).toHaveBeenCalledTimes(2);
  await store.save({ key, base: newer.current!.revision, value: null });
  expect(await store.save({ key, base, value })).toEqual({ accepted: false, current: null });
  const restored = new CodexDrafts(file);
  await restored.initialize();
  expect(restored.list()).toEqual([]);
});

test("invalid data and unreadable stores never replace a saved draft", async () => {
  const { file, store } = await fixture();
  await store.save({ key, base: null, value });
  const before = await fs.readFile(file, "utf8");
  for (const edit of [{ key: "wrong", value }, { key: "project:x", value },
    { key, value: { ...value, text: "x".repeat(MAX_CODEX_MESSAGE_LENGTH + 1) } }]) {
    await expect(store.save({ ...edit, base: null })).rejects.toThrow();
  }
  expect(await fs.readFile(file, "utf8")).toBe(before);
  await fs.writeFile(file, "invalid");
  const broken = new CodexDrafts(file);
  await expect(broken.initialize()).rejects.toThrow();
  await expect(broken.save({ key, base: null, value })).rejects.toThrow();
  expect(await fs.readFile(file, "utf8")).toBe("invalid");
});
