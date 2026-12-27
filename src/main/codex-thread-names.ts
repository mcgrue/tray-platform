import { promises as fs, unwatchFile, watchFile } from "fs";
import os from "os";
import path from "path";
import { isCodexSessionId } from "../shared/codex-message";

/** Codex appends a new entry when a thread is named or renamed. */
export function parseThreadNames(index: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const line of index.split("\n")) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (!isCodexSessionId(row?.id) || typeof row.thread_name !== "string") continue;
      const name = row.thread_name.trim().replace(/\s+/g, " ");
      if (name) names.set(row.id, name);
      else names.delete(row.id);
    } catch { /* An incomplete line must not hide the other threads. */ }
  }
  return names;
}

export function watchCodexThreadNames(update: (names: ReadonlyMap<string, string>) => void,
  home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex")) {
  const file = path.join(home, "session_index.jsonl");
  let revision = 0;
  const refresh = async () => {
    const current = ++revision;
    const index = await fs.readFile(file, "utf8").catch(() => "");
    if (current === revision) update(parseThreadNames(index));
  };
  // Names may arrive after Stop. Watch the index once, independent of the number of cards.
  watchFile(file, { persistent: false, interval: 3000 }, refresh);
  void refresh();
  return () => { revision++; unwatchFile(file, refresh); };
}
