import { createHash } from "crypto";
import { AttentionService } from "./attention-service";
import { CodexMessageService } from "./codex-message-service";
import { CodexQuestionService } from "./codex-question-service";
import { attentionOperations } from "./attention-operations";
import { CodexInstanceMessages } from "./codex-instance-messages";
import { CodexProjectSessions } from "./codex-project-sessions";
import { createCodexCompletionResume } from "./codex-completion-resume";
import { CodexApprovalService } from "./codex-approval-service";
import { CodexIpcClient } from "./codex-ipc";
import { CodexInstancesSnapshot, ProcessDescriptor } from "../shared/codex-instances";

export async function createCodexRuntime(attention: AttentionService,
  codexInstances: { list(): CodexInstancesSnapshot; refresh(): Promise<CodexInstancesSnapshot> },
  processes: () => Promise<ProcessDescriptor[]>, verifyProcesses: (rows: Array<{ pid: number; startedAt: string }>) => Promise<boolean>,
  createClient?: () => CodexIpcClient) {
  const codexApprovals = new CodexApprovalService(attention);
  await codexApprovals.initialize();
  const codexProjects = new CodexProjectSessions({ processes,
    completed: (instance, sessionId, turnId, text, status) => {
      const id = "completion-" + createHash("sha256").update(JSON.stringify([sessionId, turnId])).digest("hex");
      void attention.upsert("codex", id, {
        title: `Codex ${status === "completed" ? "done" : status}: ${instance.title || "project"}`,
        codexSessionId: sessionId, project: instance.workspace, description: text.slice(0, 18000), sound: "icq",
        origin: { kind: "vscode-codex", codexPid: instance.codexPid, codexStartedAt: instance.codexStartedAt,
          vscodePid: instance.vscodePid, vscodeStartedAt: instance.vscodeStartedAt, title: instance.title },
      }, { createOnly: true }).catch(error => { if (error.status !== 412) console.error("Cannot publish Codex project result:", error); });
    },
    interaction: async (instance, method, params, context, proposedItem) => {
      if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(method)) {
        return codexApprovals.request(instance, method, params, context, proposedItem);
      }
      const message = `Codex needs ${method}. Open this project conversation in VS Code to continue.`;
      await attention.upsert("codex", `project-interaction-${params.threadId || instance.codexPid}`, {
        title: `Codex needs input: ${instance.title || "project"}`, project: instance.workspace, description: message,
        ...(typeof params.threadId === "string" ? { codexSessionId: params.threadId } : {}), sound: "icq" });
      throw new Error(message);
    },
  });
  const codexMessages = new CodexMessageService(createClient, codexProjects,
    createCodexCompletionResume(codexInstances, codexProjects), async item => {
      const instances = codexInstances.list().instances;
      const origin = item.origin;
      const instance = instances.find(row => origin?.kind === "vscode-codex" && row.codexPid === origin.codexPid &&
        row.codexStartedAt === origin.codexStartedAt && row.vscodePid === origin.vscodePid && row.vscodeStartedAt === origin.vscodeStartedAt)
        || instances.find(row => row.workspace && item.project && (process.platform === "win32" ? row.workspace.toLowerCase() === item.project.toLowerCase() : row.workspace === item.project));
      if (!instance) throw new Error("No running Codex instance is available for this project. Open it in VS Code and refresh settings.");
      return codexProjects.turnSettings(instance, item.codexSessionId || "");
    });
  const codexInstanceMessages = new CodexInstanceMessages({ inventory: codexInstances, messages: codexMessages, projects: codexProjects,
    verifyProcesses, createClient });
  const codexQuestions = new CodexQuestionService(codexMessages);
  const operations = attentionOperations(attention, codexMessages, codexQuestions, codexApprovals);
  return { operations, codexProjects, codexMessages, codexInstanceMessages, codexApprovals };
}
