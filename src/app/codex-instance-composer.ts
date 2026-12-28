import { CodexInstance, CodexInstanceConversation, CodexInstancesBridge, CodexInstancesSnapshot } from "../shared/codex-instances";
import { CodexMessageReceipt, MAX_CODEX_MESSAGE_LENGTH } from "../shared/codex-message";
import { sameMessageDraft } from "../shared/codex-attachments";
import { AttachmentDraft, attachmentMessage, mountCodexAttachmentsUI, newAttachmentDraft } from "./codex-attachments-ui";
import { createCodexMessageInput } from "./codex-message-input";
import { CodexTurnOptions, CodexTurnSettings } from "../shared/codex-turn-controls";
import { mountCodexTurnControls } from "./codex-turn-controls-ui";
import { mountDraft } from "./codex-drafts";
import { mountQueue } from "./codex-queue-ui";

interface Draft {
  sync?: ReturnType<typeof mountDraft>; sentVersion?: number; notice?: HTMLElement;
  instance: CodexInstance; conversations: CodexInstanceConversation[]; conversationId: string; text: string; attachments: AttachmentDraft;
  loading: boolean; sending: boolean; sendRevision: number; available: boolean; loaded: boolean; selectionMissing: boolean; status: string; error: string;
  options?: CodexTurnOptions; settings?: CodexTurnSettings; settingsRevision: number;
}
const identity = (row: CodexInstance) => JSON.stringify([row.codexPid, row.codexStartedAt]);
const target = (row: CodexInstance) => ({ codexPid: row.codexPid, codexStartedAt: row.codexStartedAt });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method 'codex-instance-(?:conversations|message)': (?:Error: )?/, "");

/** A stable editor outside the table; sorting and activity snapshots cannot erase drafts. */
export function mountCodexInstanceComposer(root: HTMLElement, bridge: CodexInstancesBridge, options: { phone?: boolean } = {}) {
  const drafts = new Map<string, Draft>();
  let active: Draft | undefined, disposed = false;
  root.dataset.codexInstanceComposer = ""; root.hidden = true;
  const heading = document.createElement("h3"); heading.textContent = "New message";
  const context = document.createElement("p"); context.dataset.muted = "";
  const form = document.createElement("form");
  const conversationLabel = document.createElement("label"); conversationLabel.textContent = "Conversation";
  const select = document.createElement("select"); conversationLabel.appendChild(select);
  const refresh = document.createElement("button"); refresh.type = "button"; refresh.textContent = "Refresh conversations";
  const messageLabel = document.createElement("label"); messageLabel.textContent = "Message";
  const input = createCodexMessageInput({ phone: options.phone, label: "Message", rows: 4, maxLength: MAX_CODEX_MESSAGE_LENGTH,
    placeholder: "Tell Codex what to do next…" }); messageLabel.appendChild(input.element);
  const hint = document.createElement("p"); hint.dataset.muted = "";
  hint.textContent = "Ctrl+Enter to send. Choose an existing conversation or start a new one in this project.";
  const send = document.createElement("button"); send.type = "submit"; send.textContent = "Send message";
  const close = document.createElement("button"); close.type = "button"; close.textContent = "Close";
  const status = document.createElement("p"); status.setAttribute("role", "status");
  const error = document.createElement("p"); error.setAttribute("role", "alert");
  const attachmentRoot = document.createElement("section");
  const controlsRoot = document.createElement("section");
  const controls = mountCodexTurnControls(controlsRoot, () => {
    if (active) { active.options = controls.getDraft(); refreshUI(); }
  }, () => { if (active) void loadSettings(active); });
  const actions = document.createElement("div"); actions.dataset.composerActions = "";
  close.dataset.composerClose = ""; actions.append(close, send);
  form.append(conversationLabel, refresh, messageLabel, attachmentRoot, controlsRoot, hint, actions, status, error);
  root.append(heading, context, form);
  function bindDraft(draft: Draft) {
    const workspace = draft.instance.workspace;
    if (!workspace) return;
    const notice = draft.notice = document.createElement("div");
    form.appendChild(notice);
    draft.sync = mountDraft(notice, bridge, "project:" + workspace, {
      read: () => ({ text: draft.text, attachments: !!draft.attachments.files.length,
        conversation: draft.conversationId, instance: draft.selectionMissing ? "unconfirmed" : identity(draft.instance) }),
      protected: () => draft.sending || !!draft.options || !!draft.attachments.files.length,
      restore(value) {
        draft.text = value?.text || "";
        draft.attachments = newAttachmentDraft();
        draft.options = undefined;
        if (value) {
          draft.conversationId = value.conversation || "";
          draft.selectionMissing = value.instance !== identity(draft.instance) ||
            (!!draft.conversationId && draft.loaded && !draft.conversations.some(c => c.id === draft.conversationId));
          draft.error = draft.selectionMissing ? "Draft restored. Confirm its destination by choosing a conversation." : "";
        }
        draft.settings = undefined;
        draft.settingsRevision++;
        if (active === draft) {
          input.value = draft.text; controls.setDraft(undefined); controls.setSettings(undefined); renderChoices();
          if (draft.loaded && !draft.selectionMissing) void loadSettings(draft);
        }
      },
      refresh() { if (active === draft) refreshUI(); },
    });
  }
  const attachmentUI = mountCodexAttachmentsUI(attachmentRoot, form, bridge, () => active?.attachments, () => {
    if (active && !active.sending) active.sync?.edit();
    refreshUI();
  });
  actions.insertBefore(attachmentUI.button, send);
  const queue = mountQueue(actions, bridge, {
    target: () => active?.conversationId && !active.selectionMissing && active.available
      ? { kind: "instance", instance: target(active.instance), sessionId: active.conversationId } : undefined,
    clearOverrides: () => { if (active) { active.options = undefined; controls.setDraft(undefined); } },
    draft: () => ({ text: active?.text || "", plain: !active?.attachments.files.length && !active?.options, overrides: !!active?.options,
      blocked: !active || active.sending || active.loading || !active.available || !!active.sync?.blocked() }),
    capture: () => active?.sync?.capture(),
    confirmed: version => {
      if (active && (!active.sync || active.sync.confirmed(version))) input.value = active.text = active.error = active.status = "";
    },
    refresh: refreshUI,
  });
  const unsubscribeRecovered = bridge.onRecoveredCodexInstanceMessage?.(delivery => {
    const draft = drafts.get(JSON.stringify([delivery.target.codexPid, delivery.target.codexStartedAt]));
    if (!draft || disposed) return;
    draft.sendRevision++; draft.sending = false;
    if (delivery.message !== undefined && sameMessageDraft(delivery.message, attachmentMessage(draft.text, draft.attachments)) &&
      draft.conversationId === delivery.conversationId && JSON.stringify(delivery.options || {}) === JSON.stringify(draft.options || {})) {
      acknowledge(draft, delivery.receipt);
    } else {
      draft.error = ""; draft.status = "Previous message delivery confirmed. Your current draft is preserved.";
      if (active === draft) refreshUI();
    }
  });

  function renderChoices() {
    if (!active || disposed) return;
    select.replaceChildren();
    if (active.selectionMissing) {
      const missing = document.createElement("option"); missing.value = "__missing__";
      missing.textContent = "Choose a conversation"; missing.disabled = true; select.appendChild(missing);
    }
    {
      const placeholder = document.createElement("option"); placeholder.value = "";
      placeholder.textContent = active.loading ? "Loading conversations…" : "New conversation";
      select.appendChild(placeholder);
    }
    active.conversations.forEach(conversation => {
      const option = document.createElement("option"); option.value = conversation.id;
      option.textContent = `${conversation.title} · ${conversation.id.slice(0, 8)} · ${new Date(conversation.lastActiveAt).toLocaleString()}`;
      select.appendChild(option);
    });
    select.value = active.selectionMissing ? "__missing__" : active.conversationId;
  }
  function refreshUI() {
    if (!active || disposed) return;
    const draft = active, busy = draft.loading || draft.sending;
    context.textContent = `${draft.instance.title || "VS Code"} · ${draft.instance.workspace || "Folder unavailable"} · Codex PID ${draft.instance.codexPid}`;
    select.disabled = busy || !draft.available;
    input.disabled = draft.sending || !draft.available;
    refresh.disabled = busy || !draft.available;
    const queued = queue.update();
    send.hidden = hint.hidden = queued;
    controlsRoot.hidden = queued && !draft.options;
    send.disabled = queued || busy || !!draft.sync?.blocked() || !draft.available || draft.selectionMissing || (!draft.text.trim() && !draft.attachments.files.length);
    if (draft.options && !controls.canSend()) send.disabled = true;
    controls.setBusy(busy || !draft.available);
    attachmentUI.refresh((queued && !draft.attachments.files.length) || draft.sending || !draft.available);
    send.textContent = draft.sending ? "Sending…" : "Send message";
    status.textContent = draft.status;
    error.textContent = draft.available ? draft.error : "This Codex instance has closed or restarted. Your draft is preserved.";
  }
  async function load(draft: Draft) {
    if (disposed || draft.loading || draft.sending || !bridge.getCodexInstanceConversations) return;
    draft.loading = true; draft.error = ""; draft.status = "Loading conversations…";
    if (active === draft) { renderChoices(); refreshUI(); }
    try {
      const conversations = await bridge.getCodexInstanceConversations(target(draft.instance));
      if (disposed) return;
      draft.conversations = conversations;
      if (draft.conversationId && !conversations.some(row => row.id === draft.conversationId)) {
        draft.selectionMissing = true;
        draft.options = undefined;
        if (active === draft) controls.setDraft(undefined);
      }
      if (draft.selectionMissing) draft.error = "Choose a conversation to confirm the draft destination.";
      draft.loaded = true;
      if (active === draft && draft.conversationId) queue.retry();
      draft.status = conversations.length ? "" : "No saved conversations in this project. Send a message to start one.";
      void loadSettings(draft);
    } catch (reason) { draft.error = errorText(reason); draft.status = ""; }
    finally {
      draft.loading = false;
      if (!disposed && active === draft) { renderChoices(); refreshUI(); }
    }
  }
  async function loadSettings(draft: Draft) {
    if (disposed || !bridge.getCodexInstanceTurnSettings || !draft.available || draft.selectionMissing) return;
    const revision = ++draft.settingsRevision, conversationId = draft.conversationId;
    draft.settings = undefined;
    if (active === draft) controls.setSettings(undefined);
    try {
      const settings = await bridge.getCodexInstanceTurnSettings(target(draft.instance), conversationId);
      if (disposed || revision !== draft.settingsRevision || conversationId !== draft.conversationId) return;
      draft.settings = settings;
    } catch (reason) {
      if (disposed || revision !== draft.settingsRevision) return;
      draft.settings = { models: [], current: {}, available: false, reason: errorText(reason) };
    }
    if (active === draft) { controls.setSettings(draft.settings); refreshUI(); }
  }
  async function submit() {
    const draft = active;
    if (!draft || disposed || send.matches(":disabled") || !bridge.sendCodexInstanceMessage) return;
    draft.sentVersion = draft.sync?.capture();
    const revision = ++draft.sendRevision;
    draft.sending = true; draft.error = ""; draft.status = "Sending to Codex…"; refreshUI();
    try {
      await attachmentUI.upload(draft.attachments);
      const message = attachmentMessage(draft.text, draft.attachments);
      const receipt = draft.options ? await bridge.sendCodexInstanceMessage(target(draft.instance), draft.conversationId, message, draft.options)
        : await bridge.sendCodexInstanceMessage(target(draft.instance), draft.conversationId, message);
      if (disposed || draft.sendRevision !== revision) return;
      acknowledge(draft, receipt);
    } catch (reason) { if (draft.sendRevision === revision) { draft.error = errorText(reason); draft.status = ""; } }
    finally {
      if (draft.sendRevision === revision) {
        draft.sending = false; if (!disposed && active === draft) { refreshUI(); if (!root.hidden) input.focus(); }
      }
    }
  }
  function acknowledge(draft: Draft, receipt: CodexMessageReceipt) {
    if (draft.sync && !draft.sync.confirmed(draft.sentVersion)) {
      draft.status = "Message delivered. A newer draft is preserved.";
      if (active === draft) refreshUI();
      return;
    }
    const creating = !draft.conversationId;
    if (creating) {
      draft.conversations.unshift({ id: receipt.sessionId, title: draft.text.slice(0, 100) || draft.attachments.files[0]?.file.name || "Attachments", lastActiveAt: Date.now() });
      draft.conversationId = receipt.sessionId;
      if (active === draft) renderChoices();
    }
    draft.text = ""; draft.error = ""; draft.attachments = newAttachmentDraft(); draft.options = undefined;
    if (active === draft) controls.setDraft(undefined);
    void loadSettings(draft);
    draft.status = creating ? "New conversation started. The response will appear in the Attention Inbox."
      : receipt.delivery === "steered" ? "Sent to the active Codex turn." : "Sent to Codex as a follow-up.";
    if (active === draft) { input.value = ""; refreshUI(); }
  }
  input.element.addEventListener("input", () => { if (active) { active.text = input.value; active.sync?.edit(); refreshUI(); } });
  select.addEventListener("change", () => { if (active) {
    if (active.conversationId === select.value && !active.selectionMissing) return;
    active.conversationId = select.value; active.selectionMissing = false;
    active.options = undefined; controls.setDraft(undefined); active.status = ""; active.error = "";
    if (active.text || active.attachments.files.length || active.sync?.blocked()) active.sync?.edit();
    void loadSettings(active); refreshUI();
  } });
  input.element.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); void submit(); }
  });
  form.addEventListener("submit", event => { event.preventDefault(); void submit(); });
  refresh.addEventListener("click", () => { if (active) void load(active); });
  close.addEventListener("click", () => { root.hidden = true; });
  return {
    open(instance: CodexInstance) {
      if (disposed) return;
      const id = identity(instance);
      let draft = drafts.get(id);
      if (draft && draft.instance.workspace !== instance.workspace) {
        draft.sync?.dispose(); draft.notice?.remove(); draft = undefined;
      }
      if (!draft) { draft = { instance, conversations: [], conversationId: "", text: "", attachments: newAttachmentDraft(), loading: false, sending: false, sendRevision: 0,
        available: true, loaded: false, selectionMissing: false, status: "", error: "", settingsRevision: 0 }; drafts.set(id, draft); bindDraft(draft); }
      if (active?.notice) active.notice.hidden = true;
      draft.instance = instance; draft.available = true; active = draft;
      if (draft.notice) draft.notice.hidden = false;
      root.hidden = false; input.value = draft.text; controls.setDraft(draft.options); controls.setSettings(draft.settings);
      renderChoices(); refreshUI();
      root.scrollIntoView({ block: "nearest" }); input.focus();
      if (!draft.loaded || draft.selectionMissing) void load(draft);
      else if (!draft.settings) void loadSettings(draft);
    },
    update(snapshot: CodexInstancesSnapshot) {
      for (const [id, draft] of drafts) {
        const instance = snapshot.instances.find(row => identity(row) === id);
        draft.available = !!instance && draft.instance.workspace === instance.workspace;
        if (instance && draft.available) draft.instance = instance;
      }
      refreshUI();
    },
    dispose() { disposed = true; queue.dispose(); unsubscribeRecovered?.(); attachmentUI.dispose(); controls.dispose(); input.dispose(); drafts.forEach(draft => draft.sync?.dispose()); drafts.clear(); root.replaceChildren(); },
  };
}
