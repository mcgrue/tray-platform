import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { attentionContent } from "../app/attention-content";
import { AttentionService } from "./attention-service";
import { parseThreadNames } from "./codex-thread-names";

test("the latest saved name wins, ignoring incomplete records and unnamed threads", () => {
  const index = [
    '{"id":"a","thread_name":"Old name"}',
    '{"id":"b","thread_name":"Temporary"}',
    '{"id":"b","thread_name":"  "}',
    '{"id":"c","preview":"A prompt is not a name"}',
    '{"id":"a","thread_name":"  Review\\n  changes 🛠  "}',
    '{"id":"a","thread_name":',
  ].join("\r\n");
  expect([...parseThreadNames(index)]).toEqual([["a", "Review changes 🛠"]]);
});

test("saved and newly arriving completions follow the session name without changing the underlying notification", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "tray-thread-names-")), "attention.json");
  const title = "Codex done: project";
  const id = "completion-" + "a".repeat(64);
  const original = new AttentionService(file);
  await original.initialize();
  await original.upsert("codex", id, { title, codexSessionId: "one", sound: "icq" });
  await original.setState("codex", id, "done");
  original.close();

  const sound = jest.fn();
  const service = new AttentionService(file, { onSound: sound });
  await service.initialize();
  const before = await fs.readFile(file, "utf8");
  const heading = (key: string) => attentionContent(service.listForDisplay().items.find(item => item.id === key)!).title;
  expect(heading(id)).toBe(title);
  const changed = jest.fn();
  service.onChanged(changed);
  service.setCodexThreadNames(new Map([["one", "Review changes"], ["two", "Fix layout"]]));
  expect(heading(id)).toBe("Codex done: project — Review changes");
  service.setCodexThreadNames(new Map([["one", "Renamed"], ["two", "Fix layout"]]));
  expect(heading(id)).toBe("Codex done: project — Renamed");
  expect(changed).toHaveBeenCalledTimes(2);
  expect(sound).not.toHaveBeenCalled();
  expect(await fs.readFile(file, "utf8")).toBe(before);
  expect(service.list().items[0]).toMatchObject({ state: "done", title });
  expect(service.list().items[0].codexThreadName).toBeUndefined();

  const second = "completion-" + "b".repeat(64);
  await service.upsert("codex", second, { title, codexSessionId: "two" });
  expect(heading(second)).toBe("Codex done: project — Fix layout");
  await service.upsert("codex", "question", { title: "Continue?", codexSessionId: "two" });
  expect(heading("question")).toBe("Continue?");
  const other = "completion-" + "c".repeat(64);
  await service.upsert("build", other, { title, codexSessionId: "two" });
  expect(heading(other)).toBe(title);
  service.close();
});
