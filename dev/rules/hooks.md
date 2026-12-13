---
description: How the hook scripts are wired, what each one does, and measured costs
paths:
  - "**/scripts/hooks/**"
  - "**/scripts/lib/**"
  - "**/settings.hooks.json"
  - "**/merge-hooks-settings.js"
---

# Hooks System

Canonical wiring lives in `config/settings.hooks.json` in this repo, merged into `~/.claude/settings.json` by the setup scripts. Scripts live in `~/.claude/scripts/hooks/` (installed from `config/scripts/hooks/`). Edit in the repo, run `node config/scripts/test-hooks.js`, then re-run setup.

What a hook prints only matters if someone gets it. Claude never sees stderr from a hook that exits 0: use `additionalContext`, or plain stdout on SessionStart and UserPromptSubmit. To reach the user, use `systemMessage`. Output over 10,000 characters is replaced by a 2,000-character preview.

Plugin hooks are separate. They run where the plugin is enabled, are not part of `settings.hooks.json`, and are not listed below.

## Current Hooks

### PreToolUse
- **block-credential-output.js**: Denies Bash and PowerShell commands that print credentials (git remote URLs, git config dumps, environment dumps, `.env` files, URLs with a login). A trailing `# allow-cred` asks the user instead and logs the kind of secret and the session (not the command) to `~/.claude/logs/hook-bypass.log`. Don't add the marker unless the user asks for it.
- **block_vault_writes.js**: Blocks non-MCP writes to an Obsidian vault (opt-in via `OBSIDIAN_VAULT`; no-ops if unset)
- **pre-tool-taint-gate.js**: Indirect-injection taint gate — asks before outbound/exfil sinks (Bash/WebFetch, Gmail, Calendar, Discord, email) while the session is tainted. Disabled by default via `TAINT_GATE_DISABLE=1`.

### PostToolUse
- **post-edit-format.js**: Auto-formats JS/TS files after edit
- **post-tool-taint-source.js**: Marks the session tainted after untrusted-source tools (web fetch/search, email, Discord)

### SessionStart
- **session-start.js**: Loads the project's focus, latest handoff, first line of each open bug and tech debt item, and paths to the full notes. Capped at 9,000 characters. Skipped on resume. No-ops without a vault
- **session-start-mcp-scan.js**: MCP tool-poisoning warning scan

### SessionEnd
- **session-end-obsidian.js**: Writes session status, monthly log, and insights to Obsidian
- **session-end.js**: Writes a local session file to the project's `.claude/sessions/` (gitignored) as a backup if Obsidian is unavailable

### PreCompact
- **pre-compact.js**: Reads Focus.md and git context to guide compaction

### Stop
- **context-warn.js**: Shows the user one message at 40% context remaining and one at 30%. `statusline.js` saves the percentage per session, since hooks don't receive it. Claude isn't told

## Hook cost (measured on one Mac, August 2026)

- **Same-event hooks run in PARALLEL.** Observed directly: all four PreToolUse
  Bash hooks resident in one 5ms sample of the process table. So an event costs
  `max(hook)`, not `sum(hook)` — a Bash call was ~81ms (the slowest one),
  not ~212ms. **Merging hooks to reduce count saves nothing.** This was measured
  precisely because the arithmetic looked like it would.
- **The floor is node, not the hook.** `node -e ''` was 57ms; `+ lib/utils`
  was 63ms. Every hook measured sat at 62–81ms. Hook *logic* is ~5ms, so
  there is nothing to optimize inside a hook — only the count of processes and
  what they call out to.
- **Never let a hook touch the network.** `post-edit-format.js` used to run
  `npx prettier`, which is a package resolver: ~420ms of npx overhead even with
  nothing to do, and 13,882ms / 21,406ms observed when it revalidated against
  the npm registry. PostToolUse blocks the turn loop, so that stalled sessions
  for 20 seconds. Now resolves a real binary and skips if absent: 511ms → 166ms.

## Removed, and why

Removed December 2026: `context-guard.js`, `pre-bash-git-push.js`, `post-bash-pr-log.js`,
`check-console-log.js` and `evaluate-session.js` wrote only to stderr and exited 0, so nobody
saw them. `context-guard.js` also never reset between sessions; `context-warn.js` replaces it.
`pre-bash-dev-server.js` acted only where tmux is installed.

Pruned July 2026 because native Claude Code features now cover them. Do not re-add without
checking whether the native path regressed.

- **post-edit-typecheck.js**: ran `npx tsc --noEmit` over the whole project after every
  `.ts`/`.tsx` edit. The `typescript-lsp` and `pyright-lsp` plugins give the same
  diagnostics incrementally, without the per-edit full-project typecheck.
- **post-edit-console-warn.js**: fired per edit, including on files still being written.
- **pre-bash-tmux-suggest.js**: predates native background tasks and `/background`.

## Learned skills vs auto memory

Two learning systems run concurrently. This is deliberate; they are not redundant.

| | `/learn` | Native auto memory |
|---|---|---|
| Writes to | `config/skills/learned/` (git-tracked, symlinked) | `~/.claude/projects/<project>/memory/` |
| Syncs across machines | Yes, via git push/pull | **No.** Machine-local, never synced |
| Trigger | `/learn` | Claude decides, automatically |
| Best for | Reusable techniques worth carrying to another machine | Per-repo build commands, local quirks, preferences |

Rule of thumb: if it should exist on every machine you work from, it belongs in a learned
skill. If it is about this checkout on this machine, auto memory is fine. Auto memory's
`MEMORY.md` index is capped at 200 lines / 25KB on load, so keep it an index and push
detail into topic files.

## Unused hook surface

Claude Code exposes roughly 28 hook events; this harness wires 6. Notable unwired ones if
a need comes up: `UserPromptSubmit`, `PostToolUseFailure`, `SubagentStart`/`SubagentStop`,
`PermissionDenied` (supports `retry: true`), `PostCompact`, `SessionStart` output fields
(`sessionTitle`, `reloadSkills`, `watchPaths`), and `InstructionsLoaded` for debugging
which rule files actually load. Hooks can also be type `http`, `prompt`, or `subagent`,
not just `command`; all current ones are `command`.

## Auto-Accept Permissions

Use with caution:
- Enable for trusted, well-defined plans
- Disable for exploratory work
- Never use the `--dangerously-skip-permissions` flag
- Configure `allowedTools` in `~/.claude.json` instead
