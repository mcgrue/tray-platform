# Restore Tray messaging to open Codex sessions

Keep the current VS Code sessions running. For now, use their own composers
for live replies and start new phone-controlled conversations through Tray.
Check the target conversation before resending anything marked unconfirmed.

## Evidence from Windows on 2026-12-21

- The Codex processes and thread writer locks were present. Tray's connection
  to `\\.\pipe\codex-ipc` failed before writing any bytes. None of the five
  installed extension bundles contained the legacy owner-discovery methods.
  An activity badge can still come from read-only history.
- In isolated profiles, a second app-server used `thread/queue/add` with a
  unique `clientUserMessageId` while the first held the thread. A local mock
  model received the follow-up after the busy turn finished, or after about
  eight seconds on an idle thread. A separate `thread/read` found each ID
  exactly once as a user item's `clientId` in the expected thread.
- These checks passed on 0.178.0-alpha.5, 0.179.0-alpha.5.1 and 0.179.0.
  On 0.179.0, direct `turn/steer` and `turn/start` from a second server both
  failed with `thread not found`. The isolated editor and phone-sized client
  checks are recorded below.

## 1. Restore plain text follow-ups

1. Share route selection across the inbox and instance composers. Keep direct
   start and steer for Tray-owned sessions. For other verified local threads,
   offer **Queue follow-up** when direct delivery is unavailable. Keep **Go**
   available. Exclude nested Codex helpers from VS Code instance discovery.
2. Have `CodexProjectSessions` use the project's bundled runtime, verify the
   thread ID, profile and project, then queue through stdio without resuming
   the thread. Check capability per build. The [CLI queue command](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-queue)
   documents text queueing. Treat the observed RPC shape as version-dependent.
3. Persist a request ID and client message ID before submission. Save the queue
   ID from the response. Show **Queued** until the matching user item is visible
   in that thread. Only then confirm delivery and dismiss the sending card.
   A closed thread may stay queued. A missing queue entry alone proves nothing.
4. Treat a failed connection before submission as rejected. Handle a lost
   queue acknowledgement as unconfirmed in `CodexAppServer` and desktop/web
   receipts. Preserve the draft and reconcile by ID across restarts. Never
   replay automatically, force another writer, or silently drop turn options.

## 2. Restore live controls

Prototype an opt-in local bridge to the app-server that owns the thread in
an isolated VS Code profile. The installed extension starts a private stdio
server. Its executable override is marked development-only. Verify the
integration before changing any working profile. Keep VS Code functional if
Tray exits, limit access to the current user and validate each target thread.

Use the owning connection for [active steering and turn starts](https://learn.chatgpt.com/docs/app-server#steer-an-active-turn).
Verify question replies reach a waiting agent immediately. Test settings,
attachments, approvals and activity separately. Keep unsupported actions in
the original client until verified. A queued follow-up can wait behind the
very turn asking a question.

## Acceptance

Use a disposable VS Code conversation and both Tray clients. Confirm one
delivery per request for busy and idle threads, including a lost reply,
Tray restart, stale instance, duplicate workspace and a thread closed before
pickup. Check actual thread IDs and turn IDs. Verify the live controls above
and existing Tray-owned behavior before rolling out to working sessions.

## Implementation and verification on 2026-12-21

- Both Tray composers offer explicit text queuing after a read-only project,
  profile and thread check. The shared ledger reconciles queued and uncertain
  requests across restarts. Missing queue entries alone never confirm delivery.
- The Electron smoke verified one busy pickup from a 390-pixel phone client
  and one idle pickup from the desktop. Each had a distinct turn and exactly
  one matching client ID. Edited text survived confirmation. Unit tests cover
  a lost acknowledgement, closed or changed targets, duplicate workspaces,
  ledger recovery, pagination, request reuse and stale process identity.
- In disposable VS Code 1.151.0 with extension 26.1215.61830 and CLI 0.179.0,
  the pilot started a turn, steered a synthetic question reply into that same
  turn and verified it once in full history. A second server queued a message
  that the extension consumed once on a different turn. A separate stdio
  fixture verified activity, model and effort, file input, an editor-side
  approval refusal, wrong-thread rejection and continued use after disconnect.
- The live bridge is a Windows-only prototype limited to the selected test
  project and profile. Working editors stay unchanged. A physical phone,
  real question-dialog dismissal and multi-window live routing remain untested.

To repeat the pilot, set `CODEX_CLI` to the installed extension's Windows
runtime, clear `ELECTRON_RUN_AS_NODE` and use the .NET 8 SDK. Run
`node dev-infrastructure/smoke-codex-pilot.cjs` and then
`node dev-infrastructure/smoke-codex-pilot-vscode.cjs`. The latter launches
a disposable editor with its own user data, extension directory and Codex
home. Set `TRAY_TEST_CODE_EXE` to a portable Code.exe if needed. Both
fixtures keep evidence on failure. Set `TRAY_KEEP_TEST_ARTIFACTS=1` to keep
successful runs as well.

# HUMAN QUESTIONS

Resolved by the user. Offer plain-text queuing on desktop and phone, limit
the executable override to a disposable profile and restart Tray only after
verifying its workers are inactive.
