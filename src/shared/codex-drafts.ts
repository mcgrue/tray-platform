/** A project draft remembers the chosen conversation and process together.
 * Inbox and answer drafts are addressed by their card and thread instead. */
export interface DraftValue {
  text: string;
  attachments: boolean;
  instance?: string;
  conversation?: string;
}
export interface SavedDraft {
  key: string;
  revision: string;
  value: DraftValue;
}
export interface DraftEdit {
  key: string;
  base: string | null;
  value: DraftValue | null;
}
export interface DraftResult { accepted: boolean; current: SavedDraft | null; }
export interface DraftBridge {
  draftSyncAvailable?: boolean;
  getCodexDrafts?(): Promise<SavedDraft[]>;
  saveCodexDraft?(edit: DraftEdit): Promise<DraftResult>;
  onCodexDraftsChanged?(listener: () => void): () => void;
}
