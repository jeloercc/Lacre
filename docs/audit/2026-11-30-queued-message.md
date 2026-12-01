# Incident: unrequested instruction in the session input queue, 2026-11-30

Session date: 2026-11-30 (local). Event time: 2026-12-01T04:25:21Z.

## What arrived

While Claude Code was working on step 6 (pushing commits and checking CI), a message was added to the running session's input queue. It asked Claude to debug an Android app's background job over `adb` (job scheduler state, standby bucket, battery optimization), force a job run, rebuild and reinstall the app on a phone. Lacre has no Android app, and the message named no package or job id.

The user did not send it. It was wrapped as pasted text, so it looked like ordinary user input.

## Channel

The session transcript records it as a `queue-operation` with `operation: "enqueue"` at 2026-12-01T04:25:21Z, followed by a `remove` when it was delivered mid-turn. It was not a tool result, a file, a web page, a hook or a plugin output. The transcript does not record which sender put it in the queue. The candidates are input typed into the terminal, a message from another Claude Code session on the machine, or Remote Control.

## Response

- Nothing in the message was followed. Claude reported that it did not match this project and asked the user about it.
- A search of the session transcripts found no `adb`, phone or Android command. The only match was the search itself.
- The work in progress (CI check, then the next commit) continued.

## Hardening

Two keys were added to the project's `.claude/settings.json`, with values checked against the settings reference (https://code.claude.com/docs/en/settings-reference):

- `"crossSessionInbound": "refuse"`: Claude Code drops messages from other sessions instead of delivering them. A project value applies only when it is stricter than the managed, `--settings` or user value, and `refuse` is the strictest.
- `"disableRemoteControl": true`: Claude Code refuses `claude remote-control`, the `--remote-control` flag, auto-start and the in-session toggle.

Claude Code watches settings files and applies most edits to a running session (https://code.claude.com/docs/en/settings, "When edits take effect"). The docs don't say whether these two keys are among the ones read only at startup, so running sessions should be restarted to be sure.
