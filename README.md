# electron-from-scratch

Screw boilerplates, let's do this piece by piece!

[![Our Tests](https://github.com/mcgrue/electron-from-scratch/actions/workflows/test.yml/badge.svg)](https://github.com/mcgrue/electron-from-scratch/actions/workflows/test.yml)

/dist/ is for US to make artifacts to (via esbuild) /build/ is for
ELECTRONBUILDER to take /dist/ and repackage

## TODO

- esbuild -> (dont minifify, do output sourcemaps: gives you code coverage!)
- nyc (code coverage)
- jest

- implement packaage.json's scripts.build-types

* Currently, src/main/index.ts is the only "hardpoint" for the node server code,
  as defined in build-infrastructre/esbuild.js 's `entryPoints`

## Test output

Each Jest suite and each smoke that creates fixtures uses its own temporary
directory. Successful runs remove it after teardown. Failed runs keep it and
print the path. Set `TRAY_KEEP_TEST_ARTIFACTS=1` to keep successful runs too,
for example when reviewing screenshots. Restart checks share the same directory
until the parent finishes. Cleanup only removes the directory the run created.

## Attention inbox

Titlebar colors are loaded from `.env` at startup (see `.env.example`):

```dotenv
TRAY_PLATFORM_TITLEBAR_ACTIVE_COLOR="#344768"
TRAY_PLATFORM_TITLEBAR_INACTIVE_COLOR="#232c3b"
TRAY_PLATFORM_TITLEBAR_ACTIVE_TEXT_COLOR=""
TRAY_PLATFORM_TITLEBAR_INACTIVE_TEXT_COLOR=""
```

Use quoted `#RRGGBB` colors. The optional text colors apply to title text and
Windows/Linux window-control symbols. Leave either text color blank or unset to
choose black or white for contrast in that state; macOS retains its traffic lights.
Restart the app after changing these values. Smoke scripts set
`TRAY_PLATFORM_SMOKETEST=1`, overriding both idle backgrounds to army olive `#4b5320`
and both text colors to white. Window titles get the `smoketest - ` prefix,
including after renderer reloads.
After building, `yarn electron dev-infrastructure/smoke-titlebar.cjs` checks
color overrides, focus-event updates, title changes, reloads, and close-to-tray.

Run `yarn start` (or `yarn dev` for the existing watch workflow). The attention
inbox opens on startup. Minimizing keeps it in the taskbar for normal restoration
and focus. Double-click the tray icon to open or focus it, or use the tray menu.
Pending items support Go and Done; history supports
Reopen. Closing the window keeps the tray process running; use its Quit command
to exit. Data is stored in `attention.json` in Electron's user-data directory.
The **Attention Inbox** tab shows the pending count in a red badge on desktop and
phone. It updates live across tabs and hides when no items are pending.
Only Pending and Done states are supported. On upgrade, previously snoozed items
return to Pending without replaying sounds or push notifications. Their content
and timestamps are retained, and the store is migrated atomically to version 2.

While any inbox items are pending, the titlebar cycles amber, purple, and teal
once per second and the tray icon alternates its normal and alert images.
This continues when the window is focused, hidden, minimized, or reloaded, and
starts for saved pending items when the app launches. Windows/Linux additionally
request taskbar attention while unfocused; macOS uses a critical Dock bounce
while unfocused and resumes it when focus leaves. Resolving the last
pending item stops the signal and restores the configured titlebar and tray icon.

New pending work still opens a hidden or minimized inbox on its Pending view
without taking keyboard focus. Duplicate deliveries, metadata edits, and startup
restoration do not reopen the inbox. Explicit tray/menu/shortcut actions focus it.
After updating, quit and relaunch Tray Platform to load the new window behavior.

Windows presentation check: `yarn pre-build`, then clear `ELECTRON_RUN_AS_NODE`
and run `yarn electron dev-infrastructure/smoke-attention-presentation.cjs`.
It checks cycling titlebar/native overlay colors, persistent tray-image changes,
hidden/minimized opening, restoration after clearing pending items, and unchanged
OS foreground with zero inbox focus events. macOS Dock calls have unit coverage;
native bounce acceptance must be run on macOS.

Robots can explicitly submit an attention item from this desktop:

```powershell
$item = @{
  title = 'Build finished'
  description = 'Next: inspect the inventory repro'
  project = 'dredmor'
  sound = 'fanfare'
  destination = @{ kind = 'url'; url = 'https://example.com/build/123' }
} | ConvertTo-Json -Depth 4
Invoke-RestMethod 'http://localhost:22222/api/attention/build/run-123' -Method Put -ContentType 'application/json' -Body $item
```

The source/id pair deduplicates retries. Updating it preserves Pending/Done
state and does not replay sound; use a new ID for a new request. Sound values
are IDs in `src/shared/sounds.json`, such as `fanfare`, `fail`, and `icq`.

- `GET /api/attention`: `{ items, error? }` snapshot.
- `PUT /api/attention/:source/:id`: create/update; returns `{ item }`.
- `POST /api/attention/:source/:id/state`: `{ state }`; accepts `pending` or `done`.
- `GET /api/windows`: `{ windows }`; copy a complete window descriptor into an item's `destination`.

New API routes accept loopback callers without a browser Origin header. Existing
sound/speech GET endpoints continue working and do not create inbox entries.
Go opens HTTP(S) links or activates a chosen Windows window without completing
the item. Closed/replaced windows must be selected again.

For create-only delivery, send `If-None-Match: *` with the attention PUT. An
existing source/id returns HTTP 412 without changing the entry, its timestamp,
its selected destination, or its disposition. Ordinary PUT updates keep their
existing behavior.

## Codex instance activity

Each entry on **Codex Instances** starts with an activity icon: blue play for
Working, amber pause for Waiting on input or approval, green check for Idle,
and a gray question mark for Unknown. Hover for the meaning; screen readers
receive the same status label. Idle describes execution state, not task success.

Activity is checked every 10 seconds separately from the five-minute process
scan. Tray uses native thread snapshots (stream version 11) for conversations
attributed to each running process. When that feed is unavailable, Tray checks
the local session record for the same thread and turn. A completed or interrupted
turn counts as Idle. An open turn needs execution evidence within the last
30 seconds to count as Working. Missing or ambiguous evidence stays Unknown.
Tray-owned workers report their turn and approval status under the selected
VS Code instance, without adding extra rows. Working takes precedence over
Waiting. Idle requires every observed conversation to be idle. Checks older
than 30 seconds show Unknown. No messages, approvals, or turns are sent.
Quit and reopen Tray Platform after building to load the activity reader.

Unknown activity includes an explanation and the last confirmed activity time
(or "No confirmed activity yet"). Desktop entries show these below the title;
on phone, expand the instance. Reasons distinguish unavailable history, uncertain
conversation mappings, unavailable processes/connections/owners, snapshot timeouts,
unsupported activity protocols/states, and stale checks. **Refresh now** rescans
instances and schedules another activity check. Last-confirmed times survive failed
checks and rescans for the same process, but do not transfer to a restarted process
or persist across a Tray restart. A confirmed activity state does not imply task
success. Raw protocol errors and conversation content are not included in diagnostics.

After building, `yarn electron dev-infrastructure/smoke-codex-activity-diagnostics.cjs`
checks explanations, refresh/recovery, stale observations, keyboard focus and
phone disclosures in isolated desktop and phone-sized browser fixtures.

Choose **Message** beside an instance to compose a message. The picker lists saved
conversations in that project, including idle conversations with no recent
execution history. Leave **New conversation** selected to create a conversation
and send, or select an existing conversation. **Send message** and Ctrl+Enter
use direct delivery. New conversations run in a Tray-owned Codex app-server
using the installed runtime and normal Codex configuration. An existing
conversation can use its live owner or the explicit text queue described below.
Tray preserves configured
approval and sandbox policies. Command/file approvals appear in the shared inbox;
other unsupported interactive requests produce an inbox notice to continue in
VS Code. Responses appear in the Attention Inbox and can receive follow-ups there.
Keep Tray Platform running while its conversations work; quitting stops its runtimes.
Single local project folders are supported. Closed or restarted instance targets
fail visibly. New conversations remain selected after sending, so subsequent
messages continue the same conversation.
Drafts survive sorting, activity updates, closing the composer, and switching
instances. They are kept in memory until Tray Platform reloads or quits.

Validate with `yarn electron dev-infrastructure/smoke-codex-instance-messages.cjs`
after building. The smoke exercises the real desktop/preload path with isolated
Codex delivery fixtures, including conversation selection and draft retention.
`CODEX_CLI=<installed codex.exe> node dev-infrastructure/smoke-codex-project-sessions.cjs`
checks thread creation, saved-thread resumption, steering, and response delivery
against the installed runtime with isolated history and a local fixture provider.
The background runtime uses the documented
[Codex app-server protocol](https://learn.chatgpt.com/docs/app-server).

### Synced message drafts

Tray saves unsent text for **New instruction**, **Message Codex** and the
instance composer. Open the same card or project on desktop or phone to
continue. A project draft remembers its chosen conversation. If the process
restarted or the conversation disappeared, choose a destination again before
sending. Structured answers, turn overrides and file contents stay local.
Reselect files or choose **Continue without files** on a restored draft.

Draft edits sync after a short pause. If two devices edit concurrently, choose
**Keep mine** or **Use synced draft**. Delivery clears only the revision sent.
Reopening, retrying a draft save or reconnecting never submits a message.
Check Codex before retrying an unconfirmed delivery.

The desktop stores draft text in `codex-drafts.json` under its user-data
directory. The limit is 256 drafts or 4 MiB. Unsynced changes use desktop
local storage or phone tab session storage when available. Keep the tab open
if a save fails. With one allowed Tailscale login, that login shares desktop
drafts. With several, set `draftUser` in `web-config.json` to the owner's
allowed login to enable sync for that user only.

Run `node node_modules/electron/cli.js dev-infrastructure/smoke-synced-drafts.cjs`
after building to check both clients in isolation.

### Queue follow-up

When direct delivery is unavailable, **Queue follow-up** appears in the
desktop and phone composers for verified local projects and saved threads.
Use the button explicitly. Keyboard shortcuts never queue an instruction.
Remove attachments and turn overrides first. Use **Go** and answer in Codex
for an immediate reply, a structured question or an approval.

**Queued** means Codex accepted the request for later. Pickup can wait for a
busy turn to finish or for you to reopen the conversation. Tray keeps checking
after a restart. It moves the original card to Done only when the exact
client message ID appears in that thread and the card is unchanged. If delivery is
unconfirmed, use **Check queue**
and inspect the conversation before sending again. Tray never resubmits it.
The queue ledger in `codex-queue.json` stores IDs and a fingerprint without
the message text. Only one outstanding follow-up is allowed per thread.

For verification, set `CODEX_CLI` to the installed Windows extension's
`codex.exe`, clear `ELECTRON_RUN_AS_NODE`, build Tray and run
`yarn electron dev-infrastructure/smoke-codex-queue.cjs`. The smoke uses
two Codex runtimes with isolated history, a deterministic local provider and
a phone-sized browser. See [the messaging plan](CODEX-SESSION-MESSAGING-PLAN.md)
for the separate, isolated VS Code pilot.

### Message attachments

The Attention Inbox and Codex Instances composers support files and images on
desktop and phone. Choose the **paperclip** button, drop files onto the composer,
or paste an image into the message textbox (Ctrl/Cmd+V, or the phone's Paste action
when its browser/keyboard exposes clipboard images). The pasted image becomes an
attachment without replacing the message text. Images appear as small thumbnails;
other files use file icons. Click an attachment
for a larger preview with filename and size overlays. The top-right **trash**
button removes that attachment; the **red X** beside it closes the preview.
Escape or clicking outside also closes the preview.
Text/source files show a bounded text preview; other files show a file icon.
A message can contain attachments without text, including when starting
a new conversation. PNG, JPEG, GIF, and WebP images are sent as image input;
other formats are sent as local file references for Codex to read.

The PWA message boxes use an image-capable editing host so mobile browsers can
advertise image insertion to the keyboard when focused. Keyboard clipboard
suggestions remain browser/keyboard controlled. Text stays plain, including when
pasted from a formatted source; images go into the attachment strip. The app does
not read the clipboard merely because the editor receives focus.

The paperclip and send controls share a row on the right. Exceeding the file-count,
individual-size, or total-size limit shows a dismissible toast with the limits;
the existing draft stays intact. Toasts disappear after eight seconds and pause
while hovered or focused.

Each message accepts up to five files, 10 MiB per file and 20 MiB total. Files are
uploaded when you send and stored as copies under `attachments/` in Tray Platform's
user-data directory. Codex receives those copies, not the original selected files.
Uploads require the desktop inbox or an authenticated phone session; phone uploads
retain the existing origin and CSRF checks. Attachment IDs are bound to the uploader.

Attachment drafts survive live updates, tab/instance switches, and failed sends.
Successful delivery clears the draft; **Check delivery** can confirm a lost phone
response without resending. Drafts are in memory and are lost on page/app reload.
Uploaded copies remain available for conversation references, even after removing
a file from a draft; nothing is deleted automatically. Retained storage is limited
to 512 MiB or 5,000 attachments. File contents are not placed in browser storage,
web caches, delivery receipts, or push notifications.

After building, set `CODEX_CLI` to the installed `codex.exe`, clear
`ELECTRON_RUN_AS_NODE`, and run
`yarn electron dev-infrastructure/smoke-codex-attachments.cjs`. It checks both
composers through desktop IPC and authenticated phone HTTP, new/idle/active turns,
image input in the installed runtime, file copies, draft retention, upload errors,
and lost-response recovery with an isolated localhost provider. Physical phone
file selection and clipboard access require a separate manual check.

`yarn electron dev-infrastructure/smoke-codex-attachment-preview.cjs` checks the
icon strip, preview overlays, removal, keyboard/backdrop dismissal, reconnect
state, inert source previews, and narrow layouts without a Codex runtime.
`yarn electron dev-infrastructure/smoke-codex-message-input.cjs` checks the mobile
editor's plain-text paste, newlines, undo, image attachment routing, length limit,
IME composition, offline locks, and draft retention. Keyboard smartbar behavior
still requires a physical phone check.

### Phone approvals

For Tray-managed conversations, expand an **Approval required** inbox card on
desktop or phone. Review the command, working directory, permissions/network
destination, or file paths and diffs; choose **Allow once** or **Decline**.
The first decision wins across devices, and the resolved card moves to **Done**.
There are no session-wide or policy grants. Missing or incomplete file previews
disable **Allow once**. VS Code-owned conversations retain their own approvals.

Pending approvals trigger the existing phone notifications. A notification opens
and expands its card. Offline controls are disabled. If a response is lost,
**Check delivery** recovers its durable receipt without resending; **Check approval
status** refreshes the card. Canceled requests, ended turns, runtime exits, and
Tray restarts make old cards non-actionable. Unknown delivery means check the
conversation; it does not mean execution succeeded. **Done** and
**Reopen** cannot bypass approval controls.

After building, `yarn electron dev-infrastructure/smoke-codex-approvals.cjs` checks
the real desktop preload and phone HTTP paths with isolated approval callbacks,
including conflicting decisions, lost responses, expiry, preview rendering, and
notification links. It never approves a live Codex operation. A physical phone
check is separate from the automated Chromium smoke.
With `CODEX_CLI` set to the installed executable, run
`node dev-infrastructure/smoke-codex-approval-runtime.cjs` to verify actual runtime
command/file approval requests, previews, and allow/decline outcomes using an
isolated project, temporary source files, and a deterministic localhost provider.

## Codex question notifications

### Managed hooks and health monitoring

On Windows, run the following from this checkout in a normal PowerShell
session. Review the files under `integrations/codex` before approving UAC.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\codex\install-managed.ps1
```

For the enrolled Ubuntu WSL agent, run the same installer with `-Ubuntu` and
the absolute Linux Node path. For example, this installs the Ubuntu policy
and enables its health checks on the Windows desktop.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\codex\install-managed.ps1 -Ubuntu -UbuntuNode /home/grue/.nvm/versions/node/v22.14.0/bin/node
```

The installer stages a copy of Node and the bridge, then installs them with
administrator or root protection under `%ProgramData%\OpenAI\Codex\tray-platform`
or `/etc/codex/tray-platform`. Windows requires an OpenJS-signed Node executable
in Program Files. [System hooks](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)
are machine-wide. The wrapper checks the account home and Codex profile before
dispatching to the Windows listener on 22222 or the Ubuntu agent on 22324.
One profile per machine or distro is supported. Rerun the corresponding
installer after updating the bridge or Node to refresh the protected copies.

Each installer preserves unrelated registrations. It checks the system policy
in installed Codex builds, backs up the user hook file, then retires matching
user registrations and checks again. If interrupted after the protected copy,
rerun the installer to complete migration. Check for duplicate registrations
before using both layers. Existing saved user trust stays in `config.toml`.
For new profiles, also follow the instructions below for the question rule in
`AGENTS.md`. Reload active VS Code windows and restart Codex Desktop after work
finishes to pick up the change.

Rebuild and relaunch Tray Platform. The desktop checks its Windows profile and
the Ubuntu pilot (when `~/.codex/tray-platform/monitor-ubuntu` exists) at startup,
every five minutes and when a 30-second scan detects a new Codex build. It
checks the installed Windows desktop and standard VS Code extension locations
using fresh `hooks/list` calls. It also checks bridge contents against the build
and Node against the installation fingerprint. A stopped Ubuntu distro is
reported without starting it. Checks do not submit turns or test agent forwarding.

Failures create one pending inbox item per affected host and notify subscribed
phones through the usual Web Push service, independently of the hooks. A clean
check resolves the item. Right-click the tray icon for **Check Codex hooks**.
**Restore trust for verified Tray hooks** only repairs missing user trust when
the installed definitions, scripts, Node fingerprint and runtime checks agree.
It does not enable disabled hooks, rewrite managed policy, or approve a modified
definition. Reinstall or review those cases explicitly. For a read-only check
on either host, run `node integrations/codex/install-managed.cjs check`.

After a build, `node node_modules/electron/cli.js dev-infrastructure/smoke-hook-health.cjs`
checks the enrolled hosts. On a Windows machine without managed policy it
also exercises repair and refusal on script drift in a temporary profile.
The question and completion smoke fixtures verify and trust only the hooks
from their temporary profiles, even when machine-wide hooks are present.

### Install for your user

Install once for each Codex user profile. CLI and VS Code sessions using the
same Codex home share this setup across repositories. The default home is
`~/.codex` (`%USERPROFILE%\.codex` on Windows); if `CODEX_HOME` is set, use that
directory for every path below and run the installer with the same setting.

1. With Node.js installed, run this from the tray-platform repository root:

   ```powershell
   node integrations/codex/install.cjs
   ```

   This copies the bridge and its answer-correlation module into
   `~/.codex/tray-platform/` and adds four background hooks to
   `~/.codex/hooks.json`: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, and `Stop`. It preserves other
   hooks and backs up files before replacing them. Re-running it updates the
   bridge and adds missing hooks without duplicating existing hooks. The installer does not modify
   `AGENTS.md` or grant hook trust.

2. Open `/hooks` in the Codex CLI using that same profile. Review and trust the
   Tray Platform commands: `PreToolUse` with matcher
   `^request_user_input(_async)?$`, `PostToolUse` with matcher
   `^request_user_input$`, and `UserPromptSubmit` and `Stop` without matchers.
   Confirm all four are enabled and trusted. New or
   changed hook definitions require review before they can run.

3. Back up your existing `~/.codex/AGENTS.md`, then append the following section
   while preserving its current instructions. If a non-empty
   `~/.codex/AGENTS.override.md` already exists, update that active file instead;
   it takes precedence over `AGENTS.md`. Do not create an override just for
   this installation.

   ```markdown
   ## Questions requiring human input

   - When you need a human decision, clarification, or missing information, use an available structured question tool, subject to its documented restrictions and the current session's instructions.
   - Use request_user_input_async when available for questions during ongoing work. Use request_user_input when available and permitted by the current mode.
   - Include enough project/task context in the question to identify the work from an attention notification.
   - The user-level Tray Platform hook handles notification delivery for these tool calls. Do not also send a separate notification for the same question.
   - Ask only when the answer is needed. Continue independent work while an asynchronous answer is pending.
   - If neither question tool is available, ask in chat and note that the question was not submitted through the attention hook.
   ```

4. Keep tray-platform running on the same machine. After active work finishes,
   run **Developer: Reload Window** in each existing VS Code window, or restart
   the Codex CLI, then resume the conversation. Existing Codex sessions retain
   their loaded hook configuration: installing new hooks on disk does
   not enable them in those sessions, even on later turns. A newly started
   session loads the new hooks. Reload after installing and trusting new hook
   definitions; bridge-only script updates do not require this. Confirm a fresh
   session can summarize the global question rule.

5. In a scratch conversation, ask the agent to pose a choice using an available
   structured question tool. Confirm one inbox entry with the correct question
   and project, and one ICQ sound. Answer every question in the request and
   confirm its entry moves to **Done**. Repeat from another repository/client to
   verify user-level coverage. If no question tool is available, the instruction
   alone cannot enable it; use a runtime/mode that exposes one.

Separate `CODEX_HOME` profiles and other OS users need their own installation.
WSL, containers, and remote agents also need configuration and connectivity
appropriate to their environment; their loopback address may not reach the
Windows tray process.

See the official [global instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
and [hook configuration and trust](https://learn.chatgpt.com/docs/hooks) documentation.

### Behavior and maintenance

On Windows, **Codex done** completion notices show a **New instruction** field
directly on the card, including in the Done tab. When direct delivery is
available, click the **>** send button or press **Ctrl+Enter**. Otherwise
use [Queue follow-up](#queue-follow-up) when offered. Other Codex attention items
offer the same delivery through **Message Codex** and **Send message**. It targets
that item's conversation, steers an active turn, or starts a follow-up when idle.
On desktop and phone, Tray moves the sending card to **Done** as soon as Codex
confirms delivery, even without a dismissal hook. A rejected send leaves the
card and draft open. If delivery is uncertain, Tray hides the card on the
sending device and keeps the draft. Use **Show draft** in the
warning to restore it without sending anything. On the phone, **Check delivery**
can confirm the send or restore a rejected draft. A free-form message from a
question card dismisses the card without submitting a structured answer to Codex.

Async question controls appear above the Go help text. Click a suggested answer
to submit that question immediately, or type in **Your answer** and click
**Send answer(s)** (Ctrl+Enter). Typed drafts for other questions are preserved.
Tray sends the extension's structured question reply so Codex can dismiss the
matching question dialog. The Tray item becomes Done after all questions have
acknowledged answers; partial answers leave it pending.
Titles omit the notification prefix. Project/session/turn/call/tool metadata
is available in the collapsed **Details** section at the bottom of each card.
The exact original questions are loaded from the matching local session under
`CODEX_HOME/sessions` (default `~/.codex/sessions`), including older inbox items.
Missing transcripts or unverifiable question identities fail visibly. Blocking
questions must still be answered in Codex. **Message Codex** remains free-form.

Failed sends retain the draft. If delivery cannot be confirmed, check the
conversation before resending. Immediate steering of a VS Code thread requires
a client supporting local owner routing (verified against Windows extension
`26.1007.21434`). Extension `26.1215.61830` lacks that IPC endpoint. Its
bundled runtime supports queued text. Standalone CLI, WSL and remote sessions
are outside this integration.
Existing hook items work without reinstalling the bridge when their original
session header is intact. Updated hooks store a dedicated session ID as well.

Message smoke (isolated Electron profile, fixture IPC router, actual Codex
runtime with deterministic local responses): set `CODEX_CLI` to the extension's
`codex.exe`, run `yarn pre-build`, clear `ELECTRON_RUN_AS_NODE`, then run
`yarn electron dev-infrastructure/smoke-codex-messages.cjs`.

Both `request_user_input` and `request_user_input_async` create an inbox entry
with the question, choices, project directory, and session/turn/call identifiers.
Each new request plays one ICQ sound. Repeated delivery preserves the existing
entry. Answering every question in a request automatically moves its entry to
**Done**, preserving its history, title, and destination. Partial answers keep
the request pending. You can still mark **Done** manually.

The `Stop` hook also creates **Codex done: <project>** when the agent finishes a
turn, with its final response, project, session, and originating window. Desktop
and phone cards append the saved thread name when available, as in
**Codex done: tray-platform — Review inbox layout**. Each
session/turn gets one pending item and one ICQ sound; retries preserve human
edits and Done state. Sending a message in the same conversation automatically
moves its earlier pending completion entries to **Done**. The
new turn's result still creates its own pending entry. Viewing/focusing VS Code
does not acknowledge results; you can also use **Done** manually. Completion does
not resolve unanswered questions. Tool completion, interruption, session exit,
and `SubagentStop` do not create completion items. This reports the Codex Stop
event, not a guarantee that the requested work succeeded; read the final response.
Ephemeral turns (`transcript_path: null`), including the desktop app's internal
suggestion jobs, do not create completion items or sounds. Saved conversations
still notify, including JSON responses. Explicit questions are unaffected.

On Windows, new questions identify their originating Codex and VS Code processes.
**Go** (including the pending-work chooser and shortcut) uses the cached process
mapping after checking the mapped process IDs and start times. It rescans only
when a mapped process has exited or its PID has been reused. If there is no
mapping, refresh **Codex Instances** manually. Go focuses that editor window but does not select a particular Codex
conversation within the window. The card shows the originating window title and
process IDs. An explicitly chosen window or link overrides automatic navigation.
Closed/restarted processes, unavailable titles, and ambiguous identical window
titles require retrying or opening the editor directly; folder names are never
used to guess a window. Cards no longer include a destination editor. Existing
saved destinations still work; items without a destination or origin disable Go.

Run `node integrations/codex/install.cjs` after updating the bridge. If it adds
hooks (including `Stop` when upgrading from question-only notifications), trust
them and reload Codex as described above. Bridge-only updates need no reload.
Origin capture is optional: failed discovery still delivers the item. The Windows delivery
deadline is 3.5 seconds, within the installed background hook's 5-second timeout.

Validation: `yarn test --runInBand`, `yarn pre-build`, then (from a local VS Code
Codex session, with `ELECTRON_RUN_AS_NODE` unset):
`node node_modules/electron/cli.js dev-infrastructure/smoke-codex-origin.cjs`.
The isolated smoke sends a real hook payload, clicks Go with native mouse input,
verifies the foreground HWND, checks stale-origin errors, and writes a report
and screenshot in the test directory. It briefly focuses the
originating editor and attempts to restore the previous foreground window.

Completion smoke: with the same `CODEX_CLI` and Electron environment, run
`node node_modules/electron/cli.js dev-infrastructure/smoke-codex-completion.cjs`.
It holds a real runtime turn open to check that no completion appears during
work, then verifies final-response rendering, one item/sound per turn, persistent
Done state, retry deduplication, and no focus stealing. Set `TRAY_KEEP_TEST_ARTIFACTS=1`
to keep the evidence and screenshot.

Completion filtering smoke: with `CODEX_CLI` set, run
`node dev-infrastructure/smoke-codex-completion-filter.cjs`. It uses a local
fixture provider and isolated profile to verify real ephemeral turns stay silent
while saved conversations with identical JSON output still notify.

Completion dismissal smoke: with `CODEX_CLI` set and `ELECTRON_RUN_AS_NODE`
unset, run `node node_modules/electron/cli.js dev-infrastructure/smoke-codex-completion-dismissal.cjs`.
It submits two real runtime turns against a local fixture, verifies the first
completion leaves Pending when the next message is submitted, and checks that
the new result, an unanswered question, and another conversation stay pending.
It writes an inbox screenshot and report in the test directory.

Blocking answers are detected by `PostToolUse`. Async answers are detected by
`UserPromptSubmit` when the client submits a structured
`send_user_message_question_reply` envelope, during an active turn or in a later
turn. The immediate async tool result (`accepted: true`) does not dismiss anything.
During an active turn, dismissal follows Codex consuming the reply at its next
input-processing boundary.
Ordinary chat text is not treated as an answer. Matching uses the session, original
call, question index, and a hash of the question; unrelated entries stay pending.
Repeated answer delivery preserves an entry you manually reopened after dismissal.

Completion dismissal also uses `UserPromptSubmit`, matching the exact session
and only earlier completion IDs. It preserves item history and human edits.
Its separate `~/.codex/tray-platform/completion-state/` directory contains
identifiers and hashes, without message text. Keep it across bridge updates:
it handles prompts racing completion delivery and preserves manually reopened
items on retries. Existing completion entries can be acknowledged without prior
correlation metadata. Delivery is best effort while Tray is running; a later
message or repeated hook can retry failed acknowledgements.

Correlation metadata lives in `~/.codex/tray-platform/question-state/`. It stores
identifiers and question hashes, without question or answer text. Keep it across
updates so replies can match earlier requests. Entries created before installing
the answer hooks lack this metadata and may still need manual **Done**.

Keep tray-platform running on the same machine. The default endpoint is
`http://127.0.0.1:22222`; `TRAY_PLATFORM_ATTENTION_URL` can select another HTTP
loopback origin/port. Remote hosts and redirects are not used. Failed delivery
is logged to hook stderr and exits successfully. There is no background retry
worker. Answer markers persist, so re-delivering the matching question or answer
can complete a failed dismissal. Hooks tolerate answers racing question creation.
Ordinary questions written in chat and permission-approval
prompts do not create entries through this bridge. Existing completion sounds
and permission-approval hooks remain independent.

After updating tray-platform, quit and reopen it to load API changes. Disable
the four Tray Platform hooks in `/hooks` to stop notifications and
automatic dismissal, or disable only `Stop` to stop completion items. After bridge-only updates, rerun the installer; no tray
restart is needed.

Validation: `yarn test --runInBand` and `yarn pre-build`. For the complete
runtime-to-renderer smoke, set `CODEX_CLI` to the VS Code extension's bundled
`codex.exe`, clear `ELECTRON_RUN_AS_NODE`, then run
`yarn electron dev-infrastructure/smoke-codex.cjs`. It uses three real app-server
processes with deterministic local response fixtures, isolated Codex homes and
Electron data, and checks rendering, deduplication, sound requests, blocking
answers, partial async answers, async replies during/after a turn, and persisted Done history.

Validation: `yarn test --runInBand`, `yarn pre-build`, then
`yarn electron dev-infrastructure/smoke-inbox.cjs` for isolated Electron/Windows
acceptance. Clear `ELECTRON_RUN_AS_NODE` if it is set. Smoke data stays in a
separate temporary user-data directory; the live inbox is not used.

## Android attention PWA over Tailscale

The phone has **Attention Inbox** and **Codex Instances** tabs. The inbox supports
Pending/Done, question answers, and Codex instructions. Inbox cards start
collapsed to their title row; tap it to reveal the content and actions. Expansion
and drafts survive tab switches and live updates. Opening a notification expands
its target card. The instance tab
shows the desktop's live activity icons and legend, project and process details,
sorting, and Refresh. Phone entries start collapsed to their activity icon and
title; tap the title row to show or hide the folder, PIDs, and last-update details.
Expanded entries stay open across tab switches, sorting, and live updates.
Each entry has a right-aligned **⋮** menu with **Message**: select a saved
project conversation or leave **New conversation** selected to create and send.
Drafts survive tab switches and live updates. Notification links switch back to
the inbox without clearing instance drafts. Sends use persistent delivery
receipts; **Check delivery** recovers a lost acknowledgement without resending or
creating a second conversation, and preserves edits made after the original send.

The desktop must be awake with Tray Platform running. New or closed project
conversations run in the desktop's background Codex runtime as described above.
Disconnected controls are disabled; reconnecting never replays messages. Windows
navigation is hidden; URL links open on the phone. Firefox and Chrome on Android
are supported push clients. Restart Tray Platform and reload the phone page after
building this update. Validate with
`yarn electron dev-infrastructure/smoke-web-codex-instances.cjs` after building.

Item descriptions and question prompts render Markdown on desktop and phone: headings, lists,
emphasis, quotes, tables, links, and code blocks. Plain-text line breaks are
preserved. Raw HTML is displayed as text; images display their alt text without
loading remote resources. HTTP(S) links open in the system browser on desktop
and in the browser on the phone. Named links to absolute local files, such as
`[manual checks](D:/project/PLAN.md)` or `[source](<D:/My Project/main.ts:12:3>)`,
open in VS Code from the tray. The phone retrieves the linked file from the PC:
UTF-8 text up to 2 MB has a read-only preview and Download link; other files
download. Source previews highlight common languages (including TypeScript,
JavaScript, C/C++, C#, Python, PowerShell, JSON, HTML, CSS, and YAML) based on the
filename. Unknown formats and sources over 100,000 characters remain plain text.
Highlighting runs on the PC; previews still prohibit scripts, preserve line
links, and download the original bytes. Files must be 20 MB or smaller.
File access requires the same Tailscale authorization as the inbox and an actual
Markdown link in that item's description or verified question prompt. File
contents are never cached; HTML and scripts are displayed as text. Relative
paths, network shares, and arbitrary app/command URLs remain inactive.
Reload the phone page after updating; restart
the desktop app to load its updated renderer and link handler. Multiline question
titles use their first nonempty line; answers retain the original full prompt.

Build with `yarn pre-build`. Configure the dedicated web listener using the
current Tailscale device's user and HTTPS name:

```powershell
node dev-infrastructure/configure-attention-web.cjs --discover
```

This creates `web-config.json` in `%APPDATA%/electron-from-scratch`, with an
explicit allowed Tailscale login, HTTPS origin, and loopback port 22223. Pass
`--user-data`, `--origin`, `--user`, or `--port` to override these values. An
existing different configuration is preserved unless `--replace` is supplied;
replacement keeps a backup. Set `enabled` to `false` and restart to disable it.

Quit/reopen Tray Platform, inspect `tailscale serve status`, then configure the
private HTTPS proxy (enable tailnet HTTPS certificates if prompted):

```powershell
tailscale serve --bg --https=443 http://127.0.0.1:22223
```

Tailnet access policy must allow your phone to reach the desktop on TCP 443.
Use Serve's tailnet sharing, not public Funnel. Never proxy the existing hook
port 22222: its API trusts loopback callers. The new web listener binds only to
127.0.0.1 and requires Serve's allowed-user identity header, exact external host,
and same-origin CSRF-protected writes. Other local processes remain trusted.

Open the Serve URL in Firefox or Chrome on the phone while connected to Tailscale.
In Firefox, use the three-dot menu → **Install** / **Add to Home screen**. Then
choose **⋮ → Phone notifications → Enable
notifications** and **Send test notification**. Push uses encrypted outbound
requests to Mozilla's push service or Chrome's FCM service; no public inbound app
endpoint is needed. Firefox Android also uses Google's messaging infrastructure
for device delivery. Use a normal browsing window and allow notifications in
both the browser's site settings and Android's application settings.
Notifications contain the project and item title. Opening one requires Tailscale.
Android/browser notification permissions and battery settings affect delivery.

`web-push.json` stores the stable private VAPID key and device subscriptions;
keep this file private and preserve it across updates. New pending items trigger
pushes. Startup and manual reopening do not replay the existing backlog.
Pushes expire after five minutes, retry transient failures up to three attempts,
and expired subscriptions are retired. No background delivery is possible while
the desktop app is stopped. Use **Disable on this phone** to unsubscribe.

The app caches only its offline screen, styles, and icons. It does not cache
questions or queue instructions for later. Live snapshots preserve drafts.
Unknown sends remain locked to their request ID across reconnect/reload. **Check
delivery** reconciles the desktop's durable receipt; only use **I checked Codex;
allow another send** after inspecting the conversation. Confirmed receipts remain
for seven days; old request IDs cannot be admitted again. Service worker updates
wait for existing windows to close, preserving active drafts.

Validation: `yarn test --runInBand`, `yarn pre-build`, then (with
`ELECTRON_RUN_AS_NODE` cleared) `yarn electron
dev-infrastructure/smoke-attention-web.cjs`. The smoke uses an isolated HTTP proxy,
fixture Codex operations, and a real Chromium browser with no Electron preload.
Real Android lock-screen push requires a subscribed phone and manual acceptance.

`yarn electron dev-infrastructure/smoke-attention-markdown.cjs` checks Markdown
in isolated desktop and phone renderers, including narrow layout, inert HTML,
external links, local-file editor opening, phone preview/download clicks,
snapshot updates, and draft preservation.

`yarn electron dev-infrastructure/smoke-question-markdown.cjs` also checks full
question formatting, compact titles, original answer identity, partial answers,
and draft retention in desktop and phone renderers with isolated delivery.

`yarn electron dev-infrastructure/smoke-attention-file-highlight.cjs` checks phone
source colors, multiline tokens, line targets, narrow layout, and original-file
downloads through the authenticated preview route.

References: [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve),
[Web Push](https://web.dev/articles/push-notifications-overview), and
[web-push library](https://github.com/web-push-libs/web-push).
Firefox guidance: [install a web app](https://support.mozilla.org/en-US/kb/use-web-apps-firefox-android)
and [Web Push notifications](https://support.mozilla.org/en-US/kb/push-notifications-firefox).

## Take me there

Press `Ctrl+Alt+Space`, or choose **Take me there** in the tray menu. One pending
item opens its destination; several show a chooser. Filter by title/source,
use arrows to select, Enter to go, and Escape to close. Done items
are excluded. Going to work keeps it pending until you explicitly mark Done.

Change the binding under **Keyboard shortcuts** in the application. Requested
bindings persist in `shortcuts.json`; registration conflicts are shown there,
and the tray/menu button remains available. Validate with
`yarn electron dev-infrastructure/smoke-navigation.cjs` after building.

## Context bookmarks

Press `Ctrl+Alt+B` to capture the foreground window before the editor opens.
Choose an attention item or enter a project, then write the next action. The
capture shortcut is configurable alongside the navigation shortcut. Capture
failures still allow a note without a destination. **Resume note** on an inbox
item edits its context; **Context bookmarks** also supports standalone project
notes, project filtering, Edit, and Go.

Robots use `GET /api/bookmarks` and `PUT /api/bookmarks/:source/:id`. Creation
requires a title and either `project` or `attention: { source, id }`; optional
fields include `destination` and `robotHint`. Later PUTs may update individual
fields. Human notes are edited through the UI; robot updates preserve them and
reject `humanNote` in API requests. Human edits preserve robot hints. Completing
an attention item keeps its notes, and the chooser displays its resume context.

Bookmarks persist separately in `bookmarks.json` under the same user-data
directory. Run `yarn electron dev-infrastructure/smoke-bookmarks.cjs` after
building for isolated capture, notes, API, and restart acceptance checks.
