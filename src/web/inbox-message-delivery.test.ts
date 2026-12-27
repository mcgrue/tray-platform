import { randomUUID } from "crypto";
import { WebAttentionBridge } from "./web-attention-bridge";

function fixture() {
  const storage = new Map<string, string>();
  Object.defineProperty(global, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
  } });
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID } });
  const bridge = new WebAttentionBridge(() => {}, () => {});
  const request = jest.spyOn(bridge, "request");
  const recovered = jest.fn();
  bridge.onRecoveredDelivery(recovered);
  const send = () => bridge.sendAttentionMessage("codex", "card", "private draft");
  return { bridge, request, recovered, send, storage };
}

const globals = ["sessionStorage", "crypto", "fetch"].map(key => [key, Object.getOwnPropertyDescriptor(global, key)] as const);
afterEach(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(global, key, descriptor);
    else delete (global as any)[key];
  }
});

test("an explicit rejection leaves the composer available, with no pending receipt", async () => {
  const { bridge, request, send } = fixture();
  request.mockResolvedValueOnce({ state: "rejected", error: "Turn refused" });
  await expect(send()).rejects.toThrow("Turn refused");
  expect(bridge.isAttentionMessagePending("codex", "card")).toBe(false);
});

test.each([403, 408, 500, 200])("HTTP %i with no delivery receipt only unlocks on a definite refusal", async status => {
  const { bridge, send } = fixture();
  Object.defineProperty(global, "fetch", { configurable: true, value: async () => ({
    status, ok: status === 200, json: async () => status === 200 ? null : { error: "Request failed" },
  }) });
  if (status === 403) await expect(send()).rejects.toThrow("Request failed");
  else await expect(send()).resolves.toMatchObject({ delivery: "unconfirmed" });
  expect(bridge.isAttentionMessagePending("codex", "card")).toBe(status !== 403);
});

test("a dropped reply locks only the sending card until a late rejection", async () => {
  const { bridge, request, send, recovered, storage } = fixture();
  request.mockRejectedValueOnce(new Error("Lost reply"));
  await expect(send()).resolves.toMatchObject({ delivery: "unconfirmed" });
  expect(bridge.isAttentionMessagePending("codex", "card")).toBe(true);
  expect(bridge.isAttentionMessagePending("codex", "other")).toBe(false);
  expect(storage.get("tray-pending-deliveries")).not.toContain("private draft");
  await expect(send()).rejects.toThrow("previous send");
  expect(request).toHaveBeenCalledTimes(1);
  jest.spyOn(bridge, "refresh").mockResolvedValue();
  request.mockResolvedValueOnce({ state: "rejected", error: "Turn refused" });
  await bridge.checkDeliveries();
  expect(recovered).toHaveBeenCalledWith({ source: "codex", id: "card", action: "messages",
    messageOutcome: "rejected", warning: "Turn refused" });
  expect(bridge.pendingCount).toBe(0);
});

test("manual release can restore an uncertain draft but cannot unlock an in-flight send", async () => {
  const { bridge, request, send, recovered } = fixture();
  request.mockResolvedValueOnce({ state: "unknown" });
  const sending = send();
  bridge.allowAnotherSend();
  expect(bridge.pendingCount).toBe(1);
  expect(recovered).not.toHaveBeenCalled();
  await expect(sending).resolves.toMatchObject({ delivery: "unconfirmed" });
  bridge.allowAnotherSend();
  expect(bridge.pendingCount).toBe(0);
  expect(recovered).toHaveBeenCalledWith(expect.objectContaining({ id: "card", messageOutcome: "released" }));
  expect(request).toHaveBeenCalledTimes(1);
});
