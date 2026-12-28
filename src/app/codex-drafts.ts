import { DraftBridge, DraftEdit, DraftValue, SavedDraft } from "../shared/codex-drafts";

// One read per change for the whole pane, independent of the number of cards.
// Notifications carry no text. A reconnect also refreshes the snapshot.
type Listener = (row: SavedDraft | null) => void;
const feeds = new WeakMap<DraftBridge, ReturnType<typeof createFeed>>();
function createFeed(bridge: DraftBridge) {
  const listeners = new Map<Listener, string>();
  let snapshot: Map<string, SavedDraft> | undefined;
  let sequence = 0;
  async function refresh() {
    const request = ++sequence;
    try {
      const rows = await bridge.getCodexDrafts!();
      if (request !== sequence) return;
      snapshot = new Map(rows.map(row => [row.key, row]));
      listeners.forEach((key, listener) => listener(snapshot!.get(key) || null));
    } catch { /* A failed read must never clear a draft. Retry on reconnect. */ }
  }
  const unsubscribe = bridge.onCodexDraftsChanged?.(refresh);
  void refresh();
  return {
    watch(key: string, listener: Listener) {
      listeners.set(listener, key);
      queueMicrotask(() => { if (snapshot && listeners.has(listener)) listener(snapshot.get(key) || null); });
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { unsubscribe?.(); feeds.delete(bridge); }
      };
    },
  };
}

export function mountDraft(parent: HTMLElement, bridge: DraftBridge, key: string | undefined, editor: {
  read(): DraftValue;
  restore(value: DraftValue | null): void;
  protected?(): boolean;
  refresh(): void;
}) {
  if (!key || bridge.draftSyncAvailable === false || !bridge.saveCodexDraft || !bridge.getCodexDrafts) return;
  let feed = feeds.get(bridge);
  if (!feed) { feed = createFeed(bridge); feeds.set(bridge, feed); }
  const notice = document.createElement("div");
  notice.dataset.draftSync = "";
  notice.hidden = true;
  notice.setAttribute("aria-live", "polite");
  parent.appendChild(notice);
  const storageKey = "tray-unsaved:" + key;
  let base: string | null = null, pending: DraftEdit | undefined;
  let conflict: SavedDraft | null | undefined;
  let saving = false, failed = false, disposed = false, needsFiles = false, generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Only unsynchronized edits need a device copy. Never replay a send on load.
  function cache() {
    try {
      const store = location.protocol === "file:" ? localStorage : sessionStorage;
      if (pending) store.setItem(storageKey, JSON.stringify(pending));
      else store.removeItem(storageKey);
    } catch { /* Sync still works when browser storage is disabled. */ }
  }
  function render() {
    if (disposed) return;
    notice.replaceChildren();
    const action = (label: string, run: () => void) => {
      const button = document.createElement("button");
      button.type = "button"; button.textContent = label; button.onclick = run;
      notice.append(" ", button);
    };
    if (conflict !== undefined) {
      notice.append("This draft changed on another device.");
      action("Keep mine", () => {
        base = conflict?.revision ?? null;
        conflict = undefined;
        edit();
      });
      action("Use synced draft", () => { if (conflict !== undefined) restore(conflict); });
    } else if (failed) {
      notice.append("Draft not synced. Keep this window open.");
      action("Retry save", () => void flush());
    }
    if (needsFiles) {
      notice.append(" Reselect attachments before sending.");
      action("Continue without files", () => { needsFiles = false; edit(); });
    }
    notice.hidden = !notice.childNodes.length;
    editor.refresh();
  }
  function restore(row: SavedDraft | null) {
    ++generation;
    pending = conflict = undefined;
    base = row?.revision ?? null;
    failed = false; needsFiles = !!row?.value.attachments;
    cache();
    editor.restore(row?.value ?? null);
    render();
  }
  function receive(row: SavedDraft | null) {
    if (disposed || saving) return;
    if (pending) {
      if (JSON.stringify(row?.value ?? null) === JSON.stringify(pending.value)) {
        base = row?.revision ?? null;
        pending = conflict = undefined; failed = false; cache(); render();
      } else if (pending.value === null && (row?.revision ?? null) !== base && !editor.protected?.()) {
        restore(row);
      } else if ((row?.revision ?? null) !== base) {
        conflict = row; render();
      } else if (failed && conflict === undefined) void flush();
      return;
    }
    if ((row?.revision ?? null) === base) return;
    if (editor.protected?.()) { conflict = row; render(); return; }
    restore(row);
  }
  async function flush() {
    if (!pending || saving || conflict !== undefined) return;
    const sent = pending;
    saving = true;
    try {
      const result = await bridge.saveCodexDraft!(sent);
      failed = false;
      if (result.accepted || JSON.stringify(result.current?.value ?? null) === JSON.stringify(sent.value)) {
        base = result.current?.revision ?? null;
        pending = pending && pending !== sent ? { ...pending, base } : undefined;
        cache();
      } else if (pending?.value === null) {
        // A confirmation raced a newer edit. The newer text wins.
        restore(result.current);
      } else conflict = result.current;
    } catch { failed = true; }
    finally {
      saving = false;
      render();
      if (pending && !failed && conflict === undefined) void flush();
    }
  }
  function edit() {
    if (disposed) return;
    const value = editor.read();
    if (value.attachments) needsFiles = false;
    if (needsFiles) value.attachments = true;
    ++generation;
    pending = { key: key!, base, value: value.text || value.attachments ? value : null };
    cache(); render();
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), 250);
  }
  const unsubscribe = feed.watch(key, receive);
  try {
    const store = location.protocol === "file:" ? localStorage : sessionStorage;
    const saved = JSON.parse(store.getItem(storageKey) || "null");
    if (saved?.key === key && (saved.value === null || typeof saved.value?.text === "string")) {
      base = saved.base;
      pending = saved;
      needsFiles = !!saved.value?.attachments;
      queueMicrotask(() => {
        if (!disposed && pending === saved) { editor.restore(saved.value); render(); void flush(); }
      });
    }
  } catch { /* No unsynced copy available. */ }
  return {
    edit,
    blocked: () => needsFiles || conflict !== undefined,
    capture: () => generation,
    confirmed(sent: number | undefined) {
      if (sent !== generation) return false;
      ++generation;
      needsFiles = false;
      if (conflict !== undefined) { restore(conflict); return false; }
      pending = { key: key!, base, value: null }; cache();
      void flush();
      return true;
    },
    dispose() { disposed = true; unsubscribe(); clearTimeout(timer); void flush(); notice.remove(); },
  };
}
