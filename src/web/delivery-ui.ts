import { attentionContent } from "../app/attention-content";
import { agentSource, instanceKey } from "../shared/agents";
import { AttentionItem } from "../shared/attention";
import { CodexInstance } from "../shared/codex-instances";
import { PendingDelivery } from "./pending-delivery";
import { WebAttentionBridge } from "./web-attention-bridge";

function describe(entry: PendingDelivery, items: AttentionItem[], instances: CodexInstance[]) {
  const target = entry.target;
  if (target?.kind === "instance") {
    const key = instanceKey(target.instance);
    const row = instances.find(instance => instanceKey(instance) === key);
    return { title: row?.title || row?.workspace || "Codex instance",
      detail: [target.instance.agentId, row?.workspace, `Codex PID ${target.instance.codexPid}`, row ? "" : target.instance.codexStartedAt].filter(Boolean).join(" · ") };
  }
  if (target?.kind === "attention") {
    const item = items.find(item => item.source === target.source && item.id === target.id);
    const action = { answers: "Answer", messages: "Message", approvals: "Approval" }[target.action];
    return { title: item ? attentionContent(item).title : target.id,
      detail: [action, agentSource(target.source)?.agentId, item?.project, item?.origin?.title,
        item?.origin && `Codex PID ${item.origin.codexPid}`].filter(Boolean).join(" · ") };
  }
  return { title: "Unconfirmed send", detail: entry.route };
}

export function mountDeliveryUI(section: HTMLElement, bridge: WebAttentionBridge) {
  const list = section.querySelector<HTMLUListElement>("#delivery-list")!;
  const toggle = section.querySelector<HTMLButtonElement>("#toggle-deliveries")!;
  const status = section.querySelector<HTMLElement>("#delivery-status")!;
  const check = section.querySelector<HTMLButtonElement>("#check-delivery")!;
  let items: AttentionItem[] = [], instances: CodexInstance[] = [];
  let expanded = false;
  const rows = new Map<string, ReturnType<typeof createRow>>();
  function createRow(entry: PendingDelivery) {
    const node = document.createElement("li");
    const title = document.createElement("strong"), detail = document.createElement("p");
    const dismiss = document.createElement("button"), unlock = document.createElement("button");
    const error = document.createElement("p"); error.setAttribute("role", "alert");
    dismiss.type = unlock.type = "button";
    dismiss.textContent = "Dismiss"; unlock.textContent = "Allow another send";
    dismiss.onclick = async () => {
      error.textContent = "";
      try { await bridge.dismissDelivery(entry); } catch (reason) { error.textContent = (reason as Error).message; }
    };
    unlock.onclick = () => {
      if (!confirm("Allow another send after checking this Codex conversation? The previous send may already have arrived.")) return;
      try { bridge.allowAnotherSend(entry); } catch (reason) { error.textContent = (reason as Error).message; }
    };
    node.append(title, detail, dismiss, unlock, error);
    list.appendChild(node);
    return { node, update(current: PendingDelivery) {
      const label = describe(current, items, instances);
      title.textContent = label.title; detail.textContent = label.detail;
      dismiss.setAttribute("aria-label", `Dismiss ${label.title} (${label.detail})`);
      unlock.setAttribute("aria-label", `Allow another send to ${label.title} (${label.detail})`);
      dismiss.disabled = unlock.disabled = current.busy;
    } };
  }
  function render() {
    const entries = bridge.pendingDeliveries;
    const others = entries.length - 1;
    if (others < 1) expanded = false;
    toggle.hidden = others < 1;
    if (!toggle.hidden) toggle.textContent = expanded ? "Show fewer" : `and ${others} ${others === 1 ? "other" : "others"}`;
    toggle.setAttribute("aria-expanded", String(expanded));
    section.hidden = !entries.length;
    if (section.hidden) status.textContent = "";
    const ids = new Set(entries.map(entry => entry.requestId));
    rows.forEach((row, id) => { if (!ids.has(id)) { row.node.remove(); rows.delete(id); } });
    for (const entry of entries) {
      let row = rows.get(entry.requestId);
      if (!row) { row = createRow(entry); rows.set(entry.requestId, row); }
      row.node.hidden = !expanded && entry !== entries[0];
      row.update(entry);
    }
  }
  const unsubscribeAttention = bridge.onAttentionChanged(snapshot => { items = snapshot.items; render(); });
  const unsubscribeInstances = bridge.onCodexInstancesChanged(snapshot => { instances = snapshot.instances; render(); });
  toggle.onclick = () => { expanded = !expanded; render(); };
  check.onclick = async () => {
    check.disabled = true; status.textContent = "Checking delivery…";
    try { await bridge.checkDeliveries(); status.textContent = bridge.pendingCount ? "Still unconfirmed. Check the Codex conversation before sending again." : ""; }
    catch (error) { status.textContent = (error as Error).message; }
    finally { check.disabled = false; }
  };
  render();
  return { render, dispose() { unsubscribeAttention(); unsubscribeInstances(); } };
}
