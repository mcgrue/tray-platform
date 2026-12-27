import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { CodexMessageReceipt } from "../shared/codex-message";
import { attentionOperations } from "./attention-operations";
import { AttentionService } from "./attention-service";
import { WebReceipts } from "./web-receipts";

const completion = "completion-" + "a".repeat(64);
const question = "question-" + "b".repeat(64);
const receipt: CodexMessageReceipt = { sessionId: "session", turnId: "turn", delivery: "started" };

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tray-confirmed-send-"));
  const file = path.join(dir, "attention.json");
  const attention = new AttentionService(file);
  await attention.initialize();
  for (const id of [completion, question]) await attention.upsert("codex", id, { title: id, codexSessionId: "session" });
  const send = jest.fn().mockResolvedValue(receipt);
  const operations = attentionOperations(attention, { send }, { questions: jest.fn(), answer: jest.fn() });
  return { attention, send, operations, file, dir };
}

test.each([[completion, "started"], [question, "steered"]])("only the sending card moves to Done after %s is confirmed", async (id, delivery) => {
  const { operations, attention, send, file } = await fixture();
  let confirm!: () => void;
  const result = { ...receipt, delivery };
  send.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve(result); }));
  const sending = operations.message("codex", id, "continue");
  expect(attention.get("codex", id)?.state).toBe("pending");
  expect(send).toHaveBeenCalledTimes(1);
  confirm();
  await expect(sending).resolves.toEqual(result);
  const restored = new AttentionService(file);
  await restored.initialize();
  expect(restored.get("codex", id)?.state).toBe("done");
  expect(restored.get("codex", id === completion ? question : completion)?.state).toBe("pending");
});

test("rejection and unknown delivery both leave the card pending", async () => {
  const { operations, attention, send } = await fixture();
  for (const error of ["Codex rejected the message", "Delivery unconfirmed"]) {
    send.mockRejectedValueOnce(new Error(error));
    await expect(operations.message("codex", completion, "continue")).rejects.toThrow(error);
    expect(attention.get("codex", completion)?.state).toBe("pending");
  }
  expect(send).toHaveBeenCalledTimes(2);
});

test("a prompt hook racing confirmation and sends from history do not rewrite Done", async () => {
  const { operations, attention, send } = await fixture();
  const update = jest.spyOn(attention, "setState");
  send.mockImplementationOnce(async () => {
    await attention.setState("codex", completion, "done");
    return receipt;
  });
  await operations.message("codex", completion, "first");
  await operations.message("codex", completion, "next", { mode: "plan" });
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ id: completion }), "next", undefined, { mode: "plan" });
  expect(update).toHaveBeenCalledTimes(1);
});

test("phone receipt recovery neither resends nor dismisses a manually reopened card", async () => {
  const { operations, attention, dir, send } = await fixture();
  const receipts = new WebReceipts(path.join(dir, "receipts.json"));
  await receipts.initialize();
  const requestId = Date.now() + "-" + randomUUID();
  const submit = () => receipts.run("owner", requestId, { id: completion, text: "next" },
    () => operations.message("codex", completion, "next"));
  await submit();
  expect(attention.get("codex", completion)?.state).toBe("done");
  await attention.setState("codex", completion, "pending");
  await expect(submit()).resolves.toMatchObject({ state: "succeeded", result: receipt });
  expect(send).toHaveBeenCalledTimes(1);
  expect(attention.get("codex", completion)?.state).toBe("pending");
});

test("a failed Done write preserves the successful receipt with a warning", async () => {
  const { operations, attention, send } = await fixture();
  jest.spyOn(attention, "setState").mockRejectedValueOnce(new Error("Disk full"));
  await expect(operations.message("codex", completion, "next")).resolves.toEqual({
    ...receipt, warning: expect.stringMatching(/do not resend/i),
  });
  expect(attention.get("codex", completion)?.state).toBe("pending");
  expect(send).toHaveBeenCalledTimes(1);
});
