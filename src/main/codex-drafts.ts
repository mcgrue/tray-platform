import { randomUUID } from "crypto";
import { DraftEdit, DraftResult, DraftValue, SavedDraft } from "../shared/codex-drafts";
import { isCodexSessionId, MAX_CODEX_MESSAGE_LENGTH } from "../shared/codex-message";
import { AttentionError } from "./attention-service";
import { readWebStore, writeWebStore } from "./web-store";

function validate(key: string, value: DraftValue | null) {
  if (typeof key !== "string" || !/^(inbox|project):./.test(key) || key.length > 4096)
    throw new AttentionError("Invalid draft destination");
  if (value === null) return null;
  if (!value || typeof value.text !== "string" || value.text.length > MAX_CODEX_MESSAGE_LENGTH ||
      typeof value.attachments !== "boolean") throw new AttentionError("Invalid draft");
  const clean: DraftValue = { text: value.text, attachments: value.attachments };
  if (key.startsWith("project:")) {
    if (typeof value.instance !== "string" || !value.instance || value.instance.length > 256 ||
        (value.conversation !== "" && !isCodexSessionId(value.conversation))) throw new AttentionError("Invalid project draft");
    clean.instance = value.instance;
    clean.conversation = value.conversation;
  }
  return clean;
}

/** Compare and replace a single draft. Never serialize file contents, attachment
 * paths, turn settings, or delivery requests in the draft store. */
export class CodexDrafts {
  private entries = new Map<string, SavedDraft>();
  private listeners = new Set<() => void>();
  private ready = false;
  private pending = Promise.resolve();
  constructor(private file: string) {}

  async initialize() {
    const saved = await readWebStore<SavedDraft[]>(this.file, []);
    if (!Array.isArray(saved)) throw new Error("Invalid draft store");
    for (const row of saved) {
      const value = validate(row.key, row.value);
      if (!value || typeof row.revision !== "string" || !row.revision || this.entries.has(row.key))
        throw new Error("Invalid saved draft");
      this.entries.set(row.key, { key: row.key, revision: row.revision, value });
    }
    this.ready = true;
  }
  list() {
    if (!this.ready) throw new AttentionError("Draft storage is unavailable", 503);
    return Array.from(this.entries.values());
  }
  onChanged(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  save(edit: DraftEdit): Promise<DraftResult> {
    const work = this.pending.then(async () => {
      if (!this.ready) throw new AttentionError("Draft storage is unavailable", 503);
      const value = validate(edit?.key, edit?.value);
      const { key, base } = edit;
      const previous = this.entries.get(key) || null;
      if ((previous?.revision ?? null) !== base)
        return { accepted: false, current: previous };
      if (!previous && !value) return { accepted: true, current: null };
      const current = value && { key, value, revision: randomUUID() };
      const next = new Map(this.entries);
      if (current) next.set(key, current);
      else next.delete(key);
      const rows = Array.from(next.values());
      if (rows.length > 256 || Buffer.byteLength(JSON.stringify(rows)) > 4 * 1024 * 1024)
        throw new AttentionError("Draft storage is full. Clear an old draft to save another.", 413);
      await writeWebStore(this.file, rows);
      this.entries = next;
      this.listeners.forEach(listener => listener());
      return { accepted: true, current };
    });
    this.pending = work.then(() => {}, () => {});
    return work;
  }
}
