import { AttentionBridge, AttentionItem } from "../shared/attention";
import { attentionCodexSession, MAX_CODEX_MESSAGE_LENGTH } from "../shared/codex-message";
import { CodexMessageDraft, sameMessageDraft } from "../shared/codex-attachments";
import { attachmentMessage, mountCodexAttachmentsUI, newAttachmentDraft } from "./codex-attachments-ui";
import { createCodexMessageInput } from "./codex-message-input";
import { CodexTurnOptions, CodexTurnSettings } from "../shared/codex-turn-controls";
import { mountCodexTurnControls } from "./codex-turn-controls-ui";
import { mountDraft } from "./codex-drafts";
import { mountQueue } from "./codex-queue-ui";

const MONITOR_PR_CI_MESSAGE = "Monitor the PR's CI run on a 4 minute poll - if red, fix it; if green merge it";

interface MessageUIOptions {
  phone?: boolean;
  onQueueOnly?(value: boolean): void;
  onUnconfirmed?(hidden: boolean): void;
  onConfirmed?(sent: AttentionItem): Promise<string | undefined>;
}

/** Kept mounted across inbox snapshots so incoming notifications cannot erase a draft. */
export function mountCodexMessageUI(root: HTMLElement, bridge: AttentionBridge, initial: AttentionItem, options: MessageUIOptions = {}) {
  let item = initial, sending = false, disposed = false;
  let attemptedVersion: number | undefined;
  let attemptedItem: AttentionItem | undefined;
  let attemptedMessage: CodexMessageDraft | undefined;
  let attemptedFromDraft = false;
  let attemptedOptions: CodexTurnOptions | undefined;
  const attachments = newAttachmentDraft();
  const completion = item.source === "codex" && /^completion-[a-f0-9]{64}$/.test(item.id);
  const disclosure = completion ? undefined : document.createElement("details");
  const editor = disclosure || document.createElement("section");
  editor.dataset.codexMessage = "";
  if (disclosure) {
    const summary = document.createElement("summary");
    summary.textContent = "Message Codex";
    disclosure.appendChild(summary);
  }
  const form = document.createElement("form");
  const label = document.createElement("label");
  label.textContent = completion ? "New instruction" : "Message to this Codex conversation";
  label.style.display = "block";
  const input = createCodexMessageInput({ phone: options.phone, label: label.textContent, rows: 3, maxLength: MAX_CODEX_MESSAGE_LENGTH,
    placeholder: completion ? "Tell Codex what to do next…" : "Type a message…" });
  label.appendChild(input.element);
  if (completion) input.element.setAttribute("enterkeyhint", "send");
  const hint = !completion && !options.phone ? document.createElement("p") : undefined;
  if (hint) hint.textContent = "Ctrl+Enter to send. Confirmed sends move this card to Done.";
  const send = document.createElement("button");
  send.type = "submit";
  if (completion) {
    send.dataset.sendInstruction = "";
    send.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m9 6 6 6-6 6"/></svg>';
  }
  const monitorPrCi = completion ? document.createElement("button") : undefined;
  if (monitorPrCi) {
    monitorPrCi.type = "button";
    monitorPrCi.dataset.monitorPrCi = "";
    monitorPrCi.textContent = "Monitor CI; fix/merge";
    monitorPrCi.title = MONITOR_PR_CI_MESSAGE;
    monitorPrCi.addEventListener("click", () => { void submit(MONITOR_PR_CI_MESSAGE); });
  }
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const attachmentRoot = document.createElement("section");
  const controlsRoot = document.createElement("section");
  let settingsRevision = 0;
  const controls = mountCodexTurnControls(controlsRoot, refresh, loadSettings);
  const actions = document.createElement("div"); actions.dataset.composerActions = ""; actions.append(send);
  if (monitorPrCi) actions.insertBefore(monitorPrCi, send);
  form.append(label, attachmentRoot, controlsRoot);
  if (hint) form.appendChild(hint);
  form.append(actions, status, error);
  editor.appendChild(form);
  root.appendChild(editor);
  const draftKey = (card: AttentionItem) => {
    const session = attentionCodexSession(card);
    return session && !card.approval ? "inbox:" + JSON.stringify([card.source, card.id, session]) : undefined;
  };
  function bindDraft() {
    return mountDraft(form, bridge, draftKey(item), {
      read: () => ({ text: input.value, attachments: !!attachments.files.length }),
      protected: () => sending || !!attachments.files.length || !!controls.getDraft(),
      restore(value) { input.value = value?.text ?? ""; attachments.files = []; controls.setDraft(undefined); },
      refresh,
    });
  }
  let sync = bindDraft();
  const attachmentUI = mountCodexAttachmentsUI(attachmentRoot, form, bridge, () => attachments, () => {
    if (!sending) sync?.edit();
    refresh();
  });
  actions.prepend(attachmentUI.button);
  const queue = mountQueue(actions, bridge, {
    target: () => item.source === "codex" && item.codexSessionId && item.project && !item.approval
      ? { kind: "inbox", id: item.id, updatedAt: item.updatedAt, sessionId: item.codexSessionId } : undefined,
    clearOverrides: () => controls.setDraft(undefined),
    draft: () => ({ text: input.value, plain: !attachments.files.length && !controls.getDraft(), overrides: !!controls.getDraft(),
      blocked: sending || !!sync?.blocked() || !!bridge.isAttentionMessagePending?.(item.source, item.id) }),
    capture: () => sync?.capture(),
    confirmed: version => {
      if (!sync || sync.confirmed(version)) { input.value = ""; error.textContent = ""; status.textContent = ""; }
    },
    refresh,
  });

  function refresh() {
    editor.hidden = item.source !== "codex" || !bridge.sendAttentionMessage;
    const session = attentionCodexSession(item);
    const blocked = sending || !session || !!bridge.isAttentionMessagePending?.(item.source, item.id);
    input.disabled = sending || !session;
    const queued = queue.update(item.state === "done");
    options.onQueueOnly?.(queued);
    send.hidden = queued;
    if (monitorPrCi) monitorPrCi.hidden = queued;
    if (hint) hint.hidden = queued;
    controlsRoot.hidden = queued && !controls.getDraft();
    send.disabled = queued || blocked || !!sync?.blocked() || (!input.value.trim() && !attachments.files.length);
    if (controls.getDraft() && !controls.canSend()) send.disabled = true;
    if (monitorPrCi) monitorPrCi.disabled = queued || blocked || (!!controls.getDraft() && !controls.canSend());
    attachmentUI.refresh((queued && !attachments.files.length) || sending || !session);
    controls.setBusy(sending || !session);
    const sendLabel = sending ? "Sending…" : completion ? "Send instruction" : "Send message";
    if (completion) {
      send.title = sendLabel; send.setAttribute("aria-label", sendLabel);
      send.setAttribute("aria-busy", String(sending));
    } else send.textContent = sendLabel;
    if (!session) error.textContent = options.phone ? "This item has no Codex session. Open its conversation on your desktop." : "This item has no Codex session. Use Go to open its conversation.";
  }
  async function submit(preset?: string) {
    if (disposed || sending || !attentionCodexSession(item) || !bridge.sendAttentionMessage ||
      (preset === undefined ? send.matches(":disabled") : monitorPrCi?.matches(":disabled"))) return;
    const message = preset === undefined ? attachmentMessage(input.value, attachments) : preset;
    const turnOptions = controls.getDraft();
    attemptedVersion = sync?.capture();
    attemptedItem = item;
    attemptedMessage = message;
    attemptedFromDraft = preset === undefined;
    attemptedOptions = turnOptions;
    sending = true;
    error.textContent = "";
    status.textContent = "Sending to Codex…";
    refresh();
    try {
      if (preset === undefined) await attachmentUI.upload(attachments);
      const receipt = turnOptions ? await bridge.sendAttentionMessage(item.source, item.id, message, turnOptions)
        : await bridge.sendAttentionMessage(item.source, item.id, message);
      if (disposed) return;
      if (receipt.delivery === "unconfirmed") {
        status.textContent = "";
        error.textContent = receipt.warning;
        options.onUnconfirmed?.(true);
        return;
      }
      if (preset === undefined && (!sync || sync.confirmed(attemptedVersion))) { input.value = ""; attachments.files = []; }
      controls.setDraft(undefined);
      void loadSettings();
      status.textContent = receipt.delivery === "steered" ? "Sent to the active Codex turn." : "Sent to Codex as a follow-up.";
      error.textContent = receipt.warning || await options.onConfirmed?.(attemptedItem) || "";
    } catch (reason) {
      if (!disposed) {
        status.textContent = "";
        error.textContent = (reason instanceof Error ? reason.message : String(reason))
          .replace(/^Error invoking remote method 'attention-message': (?:Error: )?/, "");
      }
    } finally {
      sending = false;
      if (!disposed) { refresh(); (preset === undefined ? input : monitorPrCi)?.focus(); }
    }
  }
  async function loadSettings() {
    if (disposed || item.source !== "codex" || !attentionCodexSession(item)) return;
    const revision = ++settingsRevision;
    if (!bridge.getAttentionTurnSettings) {
      controls.setSettings({ models: [], current: {}, available: false, reason: "Turn settings are unavailable." }); return;
    }
    let settings: CodexTurnSettings;
    try { settings = await bridge.getAttentionTurnSettings(item.source, item.id); }
    catch (reason) { settings = { models: [], current: {}, available: false,
      reason: reason instanceof Error ? reason.message : String(reason) }; }
    if (disposed || revision !== settingsRevision) return;
    controls.setSettings(settings);
    refresh();
  }
  input.element.addEventListener("input", () => { sync?.edit(); refresh(); });
  let composing = false;
  input.element.addEventListener("compositionstart", () => { composing = true; });
  input.element.addEventListener("compositionend", () => { composing = false; });
  input.element.addEventListener("keydown", event => {
    if (event.key !== "Enter" || composing || event.isComposing || event.keyCode === 229) return;
    if (completion) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) input.insertNewline();
      else if (!event.repeat) void submit();
    } else if (event.ctrlKey || event.metaKey) {
      event.preventDefault(); void submit();
    }
  });
  // Android keyboards can emit an editing action without an Enter keydown.
  input.element.addEventListener("beforeinput", event => {
    const edit = event as InputEvent;
    if (completion && !composing && !edit.isComposing && event.cancelable &&
      (edit.inputType === "insertParagraph" || edit.inputType === "insertLineBreak")) {
      event.preventDefault(); void submit();
    }
  });
  form.addEventListener("submit", event => { event.preventDefault(); void submit(); });
  disclosure?.addEventListener("toggle", () => { if (disclosure.open && !sending) input.focus(); });
  const recovered = bridge.onRecoveredDelivery?.(async delivery => {
    if (delivery.source !== item.source || delivery.id !== item.id || delivery.action !== "messages") return;
    if (delivery.messageOutcome) {
      status.textContent = "";
      error.textContent = delivery.warning || "Delivery is still unconfirmed. Check Codex before sending again.";
      options.onUnconfirmed?.(false);
      refresh();
      return;
    }
    if (attemptedFromDraft && sameMessageDraft(attemptedMessage, attachmentMessage(input.value, attachments)) &&
      JSON.stringify(attemptedOptions || {}) === JSON.stringify(controls.getDraft() || {}) && (!sync || sync.confirmed(attemptedVersion))) {
      input.value = ""; attachments.files = []; controls.setDraft(undefined);
    }
    void loadSettings();
    status.textContent = "Delivery confirmed.";
    error.textContent = delivery.warning || (attemptedItem && await options.onConfirmed?.(attemptedItem)) || "";
    options.onUnconfirmed?.(false);
    refresh();
  });
  refresh();
  void loadSettings();
  input.element.addEventListener("focus", () => queue.retry());
  return { update(next: AttentionItem) {
      if (draftKey(item) !== draftKey(next)) {
        sync?.dispose(); input.value = ""; attachments.files = []; controls.setDraft(undefined);
        attemptedItem = undefined; attemptedFromDraft = false; attemptedVersion = undefined;
        item = next; sync = bindDraft(); void loadSettings();
      } else {
        item = next;
        // The first snapshot can beat the session capability response.
        if (!sync && bridge.draftSyncAvailable) sync = bindDraft();
      }
      refresh();
    }, refreshQueue: queue.inventoryChanged,
    dispose() { disposed = true; sync?.dispose(); queue.dispose(); recovered?.(); attachmentUI.dispose(); controls.dispose(); input.dispose(); } };
}
