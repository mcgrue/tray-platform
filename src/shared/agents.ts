/** IDs are assigned by the hub and safe to use in route segments and storage keys. */
export const agentIdPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
export function agentSource(source: string) {
  const match = /^agent\.([a-z0-9][a-z0-9-]{0,39})\.(codex|codex-approval)$/.exec(source);
  return match ? { agentId: match[1], source: match[2] } : undefined;
}
export const isCodexSource = (source: string) => source === "codex" || agentSource(source)?.source === "codex";
export const instanceKey = (row: { agentId?: string; codexPid: number; codexStartedAt: string }) =>
  JSON.stringify([row.agentId || "", row.codexPid, row.codexStartedAt]);
