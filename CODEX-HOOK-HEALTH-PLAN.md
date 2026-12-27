# Codex hook reliability

Keep the four Tray notification hooks available across Codex upgrades on Windows
and the enrolled Ubuntu WSL pilot. Keep question delivery, completion delivery
and both dismissal paths on the existing loopback endpoints.

1. Reuse the installer definitions. Stage a protected runtime and bridge for the
   intended account, preserve unrelated hooks, and back up changed files. Check
   managed status in each installed Codex build before retiring user copies.
2. Check hook definitions, script integrity, enablement and effective trust on
   startup, every five minutes, on version changes and on demand. Report failed
   checks independently of the hooks through the existing inbox and Web Push.
3. Allow manual trust repair from the desktop tray only for verified, enabled
   user hooks. Never trust a changed command, implicitly enable a disabled hook,
   or silently elevate. Managed policy changes require the installer.
4. Test isolated failure, recovery, deduplication, repair safeguards and actual
   runtime discovery. Distinguish fresh runtime results from existing sessions
   and physical phone delivery.

## TODO

- [ ] **Approve Windows UAC when back at the PC.** From the repository root,
  run the installer below and approve the PowerShell prompt. Confirm it reports
  `Verified managed hooks` before checking this off. Keep the trusted user hooks
  in place until the installer verifies the switch.

  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\codex\install-managed.ps1
  ```

# HUMAN QUESTIONS

None outstanding for implementation.
