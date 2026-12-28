import { CodexQueueBridge, FollowUpResult, FollowUpTarget } from "../shared/codex-queue";

/** One explicit queue action. Enter and the ordinary send button never silently queue. */
export function mountQueue(actions: HTMLElement, bridge: CodexQueueBridge, options: {
  target(): FollowUpTarget | undefined;
  draft(): { text: string; plain: boolean; blocked: boolean; overrides: boolean };
  clearOverrides(): void;
  capture(): number | undefined;
  confirmed(version?: number): void;
  refresh(): void;
}) {
  const button = document.createElement("button");
  button.type = "button"; button.dataset.queueFollowUp = ""; button.hidden = true;
  const note = document.createElement("p");
  note.setAttribute("aria-live", "polite"); note.dataset.queueStatus = ""; note.hidden = true;
  const clear = document.createElement("button");
  clear.type = "button"; clear.hidden = true; clear.textContent = "Clear turn overrides";
  clear.addEventListener("click", () => { options.clearOverrides(); options.refresh(); });
  actions.before(clear); actions.append(button); actions.after(note);
  let key = "", revision = 0, pending = "", checking = false, enabled = false, disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let notice = "", failedRoute = false, inventoryChanged = false;
  const drafts = new Map<string, { text: string; version?: number }>();
  const storageKey = () => "tray-queue:" + key;
  function render() {
    const { text, plain, blocked, overrides } = options.draft();
    clear.hidden = !enabled || !overrides || !!pending;
    clear.disabled = checking || blocked;
    button.hidden = !enabled;
    button.textContent = pending ? "Check queue" : "Queue follow-up";
    button.disabled = checking || blocked || (!pending && (!plain || !text.trim()));
    note.textContent = notice || (enabled ? !plain ? "Remove attachments and turn overrides to queue plain text."
      : "Runs when Codex is idle. For an immediate reply, open Codex." : "");
    note.hidden = !note.textContent;
    return enabled;
  }
  function apply(result: FollowUpResult) {
    clearTimeout(timer);
    checking = false;
    enabled = result.state !== "direct";
    if (result.state === "unknown" || result.state === "queued") {
      pending = result.requestId;
      notice = result.state === "queued" ? "Queued. Waiting for Codex to pick up this follow-up."
        : "Delivery unconfirmed. Checking automatically. Do not resend.";
      timer = setTimeout(() => void check(), 4000);
    } else {
      if (result.state === "confirmed") {
        const draft = options.draft();
        const sent = drafts.get(result.requestId);
        if (draft.plain && sent?.text === draft.text) options.confirmed(sent.version);
        notice = "Follow-up delivered.";
      } else if (result.state === "rejected") {
        notice = result.reason;
      } else notice = "";
      if (pending) {
        drafts.delete(pending);
        try { sessionStorage.removeItem(storageKey()); } catch { /* receipt remains durable */ }
        pending = "";
      }
    }
    options.refresh();
  }
  async function check() {
    const target = options.target();
    if (!bridge.codexFollowUp || disposed || !target || checking) return;
    const current = revision;
    clearTimeout(timer); inventoryChanged = false;
    checking = true; render();
    try {
      const result = await bridge.codexFollowUp(pending ? { action: "receipt", requestId: pending } : { action: "route", target });
      if (!disposed && current === revision) {
        if (!pending && result.state === "rejected") {
          checking = false; enabled = false;
          notice = result.reason;
          failedRoute = true;
          if (inventoryChanged) timer = setTimeout(() => void check(), 0);
          options.refresh(); return;
        }
        failedRoute = false;
        apply(result);
      }
    } catch {
      if (disposed || current !== revision) return;
      checking = false;
      if (pending) apply({ state: "unknown", requestId: pending });
      else { failedRoute = true; options.refresh(); }
    }
  }
  button.addEventListener("click", async () => {
    const target = options.target(), draft = options.draft();
    if (!bridge.codexFollowUp || !target || checking || disposed || button.matches(":disabled") || !enabled || draft.blocked) return;
    if (pending) { void check(); return; }
    if (!draft.plain || !draft.text.trim()) return;
    const current = revision;
    const requestId = Date.now() + "-" + crypto.randomUUID();
    try { sessionStorage.setItem(storageKey(), requestId); }
    catch { notice = "Cannot save the request ID. Nothing was sent."; render(); return; }
    pending = requestId; drafts.set(requestId, { text: draft.text, version: options.capture() });
    checking = true; notice = "Queuing…"; options.refresh();
    let result: FollowUpResult;
    try { result = await bridge.codexFollowUp({ action: "enqueue", requestId, target, text: draft.text }); }
    catch { result = { state: "unknown", requestId }; }
    if (!disposed && current === revision) apply(result);
  });
  return {
    update(defer = false) {
      if (!bridge.codexFollowUp || disposed) return false;
      const target = options.target();
      const next = target ? JSON.stringify([target.sessionId, target.kind === "inbox" ? target.id : target.instance]) : "";
      if (next !== key) {
        ++revision; clearTimeout(timer); key = next; pending = ""; checking = false; enabled = false; notice = ""; failedRoute = false;
        if (target) {
          try { pending = sessionStorage.getItem(storageKey()) || ""; } catch { /* enqueue checks storage */ }
          enabled = !!pending;
          if (pending || !defer) void check();
        }
      }
      return render();
    },
    inventoryChanged() {
      if (disposed || pending) return;
      if (checking) inventoryChanged = true;
      else if (failedRoute) void check();
    },
    retry() { if (!checking && !pending && !disposed) void check(); },
    dispose() { disposed = true; clearTimeout(timer); drafts.clear(); },
  };
}
