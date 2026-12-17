import { WebAttentionBridge } from "./web-attention-bridge";

const inbox = "/api/attention/codex/question/answers";
const peer = "/api/codex-instances/agent/laptop/42/2026-12-03T08%3A00%3A00Z/messages";
const approval = "/api/attention/agent.laptop.codex-approval/request/approvals";
const storageDescriptor = Object.getOwnPropertyDescriptor(global, "sessionStorage");
let store: string;
let bridge: WebAttentionBridge;

beforeEach(() => {
  store = JSON.stringify([[inbox, "first"], [peer, "second"], [approval, "third"]]);
  Object.defineProperty(global, "sessionStorage", { configurable: true, value: {
    getItem: () => store, setItem: (_key: string, value: string) => { store = value; },
  } });
  bridge = new WebAttentionBridge(() => {}, () => {});
});
afterEach(() => {
  bridge.close();
  if (storageDescriptor) Object.defineProperty(global, "sessionStorage", storageDescriptor);
  else Reflect.deleteProperty(global, "sessionStorage");
});

test("dismissing restored sends closes only the selected card and preserves the others across reload", async () => {
  const request = jest.spyOn(bridge, "request").mockResolvedValue({ items: [{ source: "codex", id: "question", state: "pending" }] });
  const closeCard = jest.fn(), closeInstance = jest.fn();
  bridge.onDismissedAttentionDelivery(closeCard);
  bridge.onDismissedInstanceDelivery(closeInstance);
  const [question, instance, decision] = bridge.pendingDeliveries;
  await bridge.dismissDelivery(instance);
  expect(closeInstance).toHaveBeenCalledWith({ agentId: "laptop", codexPid: 42, codexStartedAt: "2026-12-03T08:00:00Z" });
  expect(closeCard).not.toHaveBeenCalled();
  expect(new WebAttentionBridge(() => {}, () => {}).pendingDeliveries).toEqual([question, decision]);
  await bridge.dismissDelivery(decision);
  expect(request).not.toHaveBeenCalled();
  expect(closeCard).toHaveBeenCalledWith("agent.laptop.codex-approval", "request");
  await bridge.dismissDelivery(question);
  expect(request.mock.calls).toEqual([["/api/attention"], ["/api/attention/codex/question/state", { state: "done" }]]);
  expect(closeCard).toHaveBeenCalledWith("codex", "question");
  expect(JSON.parse(store)).toEqual([]);
});

test("a failed card close keeps the delivery locked and can be retried", async () => {
  const request = jest.spyOn(bridge, "request")
    .mockResolvedValueOnce({ items: [{ source: "codex", id: "question", state: "pending" }] })
    .mockRejectedValueOnce(new Error("Disconnected"));
  const [question] = bridge.pendingDeliveries;
  await expect(bridge.dismissDelivery(question)).rejects.toThrow("Disconnected");
  expect(bridge.pendingDeliveries[0]).toEqual(question);
  request.mockResolvedValueOnce({ items: [] });
  await bridge.dismissDelivery(question);
  expect(JSON.parse(store)).toEqual([[peer, "second"], [approval, "third"]]);
});

test("a late receipt cannot recover a dismissed send or clear its replacement", async () => {
  const recovered = jest.fn();
  bridge.onRecoveredDelivery(recovered);
  const [first, second, third] = bridge.pendingDeliveries;
  bridge.allowAnotherSend(second);
  bridge.allowAnotherSend(third);
  let resolveReceipt!: (value: unknown) => void;
  const receipt = new Promise(resolve => { resolveReceipt = resolve; });
  const request = jest.spyOn(bridge, "request").mockImplementation(async () => receipt);
  jest.spyOn(bridge, "refresh").mockResolvedValue(undefined);
  const check = bridge.checkDeliveries();
  bridge.allowAnotherSend(first);
  request.mockResolvedValueOnce({ state: "unknown" });
  // Start another request on the same route, as the user explicitly allowed.
  await expect(bridge.answerAttentionQuestion("codex", "question", [])).rejects.toThrow("Check Codex");
  const [replacement] = bridge.pendingDeliveries;
  expect(replacement.requestId).not.toBe(first.requestId);
  resolveReceipt({ state: "succeeded" });
  await check;
  expect(recovered).not.toHaveBeenCalled();
  expect(bridge.pendingDeliveries).toEqual([replacement]);
});
