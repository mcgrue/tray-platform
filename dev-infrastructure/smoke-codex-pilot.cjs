require("./smoke-run.cjs").supervise(__filename);
const { fixture, wait } = require("./codex-pilot-fixture.cjs");
const assert = require("assert").strict, fs = require("fs"), path = require("path"), { randomUUID } = require("crypto");
async function run() {
  const f = await fixture(), { CodexAppServer, CodexIpcClient, CodexMessageService } = f.api;
  const events = [], approvals = [];
  const editor = new CodexAppServer(f.relay, f.cwd, { env: f.env,
    notification(method, params) { events.push({ method, params }); },
    async serverRequest(method) { approvals.push(method); return { decision: "decline" }; } });
  const client = onBroadcast => new CodexIpcClient("\\\\.\\pipe\\" + f.pipe, 3000, onBroadcast);
  const service = new CodexMessageService(() => client());
  try {
    const { thread } = await editor.request("thread/start", { cwd: f.cwd, ephemeral: false, modelProvider: "fixture",
      model: "gpt-6.1-sol", approvalPolicy: "on-request", sandbox: "read-only" });
    const id = thread.id, item = { source: "codex", id: "fixture", codexSessionId: id };
    const completed = turn => events.some(e => e.method === "turn/completed" && e.params.turn.id === turn);
    const start = text => editor.request("turn/start", { threadId: id, input: [{ type: "text", text }] });
    async function state() {
      let result;
      const c = client(m => { result = m.params.change.conversationState.threadRuntimeStatus; });
      try {
        await c.connect();
        const owner = await c.request("thread-owner-discovery", { hostId: "local", conversationId: id }, 1);
        assert.equal(owner.resultType, "success", JSON.stringify(owner));
        c.followThread(id, owner.handledByClientId, true);
        await wait("activity", () => result);
        return result.type;
      } finally { c.close(); }
    }
    f.hold();
    const active = (await start("Busy seed")).turn.id;
    await wait("local response", f.blocked);
    assert.equal(await state(), "active");
    await assert.rejects(service.send({ ...item, codexSessionId: randomUUID() }, "wrong owner"));
    const answer = '<send_user_message_question_reply>\n[{"questionItemId":"test","question":"Proceed?","answer":"Yes"}]\n</send_user_message_question_reply>';
    const steering = await service.send(item, answer);
    assert.equal(steering.turnId, active);
    assert.equal(steering.delivery, "steered");
    f.release();
    await wait("steered turn", () => completed(active));
    assert(events.some(e => e.params.threadId === id && e.params.turnId === active &&
      e.params.item?.type === "userMessage" && JSON.stringify(e.params.item).includes("send_user_message_question_reply")));
    assert.equal(await state(), "idle");
    console.log("Matched active turn, question envelope, status and wrong-owner rejection", id, active);
    const catalog = { available: true, provider: "fixture", models: [{ id: "gpt-6.1-sol", efforts: [{ id: "medium" }] }] };
    const settings = await service.turnSettings(item, undefined, catalog);
    assert.equal(settings.current.model, "gpt-6.1-sol");
    const filename = path.join(f.cwd, "sample.txt");
    fs.writeFileSync(filename, "fixture");
    const sent = await service.send(item, { text: "File follow-up", attachments: [{ id: randomUUID(), name: "sample.txt", path: filename, image: false }] },
      undefined, { model: settings.current.model, effort: "medium" }, catalog);
    assert.equal(sent.delivery, "started");
    await wait("file turn", () => completed(sent.turnId));
    assert(JSON.stringify(f.requests.at(-1)).includes("sample.txt"));
    assert.equal(f.requests.at(-1).reasoning?.effort, "medium");
    console.log("Verified model settings and file input", sent.turnId);
    f.tool();
    const approval = await service.send(item, "Exercise editor approval");
    await wait("declined approval", () => completed(approval.turnId));
    assert.deepEqual(approvals, ["item/commandExecution/requestApproval"]);
    service.close();
    const last = await start("Editor remains usable");
    await wait("editor turn after disconnect", () => completed(last.turn.id));
    console.log("PASS editor approval, idle start, editor after Tray disconnect", last.turn.id);
  } finally { f.release(); service.close(); editor.close(); f.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
