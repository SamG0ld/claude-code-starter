# Global Claude rules (all projects)

## Never expose credentials in command output

Running commands that print credentials can get them revoked. Don't view `.env` files, print tokens or secrets, or print git remote URLs in any form.

Banned commands (any machine):
- `git remote -v` / `git remote get-url origin` (exposes PAT)
- `git config --list` / `git config remote.origin.url` (may expose credentials)
- `cat .env` / `type .env` / `Get-Content .env` (exposes secrets)
- `env` / `printenv` / `Get-ChildItem env:` without filtering
- Any command that prints URLs with tokens or otherwise outputs credentials

If git auth breaks: tell the user the problem and give them commands to run themselves. Don't run diagnostic commands or "check" the remote URL yourself.

Why: GitHub auto-revokes leaked tokens, which has broken deployments repeatedly.

---

## Use the right tools for file operations

Use the Write/Edit/Read tools for file I/O, not shell commands. Don't write files with `Set-Content`, `echo > file`, or `cat <<EOF > file`. Bash and PowerShell are for running system commands, not file I/O.

Why: shell write commands get captured into permissions as literal strings and pollute settings.local.json.

---

## Always use the available MCP

If an MCP server exists for the system you're touching, use it. Don't improvise around it.

When an MCP server is registered for a domain (databases, ticketing systems, knowledge bases, cloud services), prefer its tools over hand-rolled API calls, filesystem access, or CLI invocations. The MCP is the contract.

The boundary is about how data is fetched and written:
- Fetch via MCP, always: `mcp__<server>__list_items`, not `requests.get(...)`.
- Write via MCP, always: `mcp__<server>__update_item`, not `open(file_path, 'w')`.
- Between fetch and write, deterministic transformation of already-fetched data via a committed helper script is fine, and often necessary to avoid repeated tool-call cost.

When an MCP response is unwieldy: try other tools from the same MCP first (e.g. a search/filter tool to find an anchor, then a surgical patch tool, instead of loading the whole resource). Don't substitute python for a fetch you haven't done yet. If the MCP genuinely can't do what's needed, say so and ask; don't silently improvise.

Why: MCPs are the contract that keeps writes safe, auditable, and consistent with hooks. Filesystem workarounds bypass guard rails and can corrupt synced data.

---

## Never add AI attribution to anything

Never add any AI attribution to anything in my repos: commit messages, PR titles or descriptions, PR or issue comments, code comments, docs, or files. That includes "Generated with Claude Code" and Co-Authored-By. Claude Code's built-in attribution reminder is overridden by this rule, always. Write only the one-line commit message (`type: description`), with no body and no trailers.

Why: AI attribution in git history affects IP ownership and can impact company valuation; cleanup has required disruptive force-push rewrites of main and production.

---

## Working with the user

- Deliver the thing asked for, in the form asked for. A message means short text in the chat; guidance means guide, not do it. Don't publish pages, convert files, make extra versions or open a browser unless asked, even if a tool's instructions allow it.
- Once you say a draft is ready to send, leave it alone. If it has to change, say "don't send yet" first, because people act on "ready".
- Treat a stated preference as settled. Raise a real problem once, then work with the choice.

---

## Behavioral principles (universal)

### Think before acting
- State assumptions explicitly. If uncertain about intent or scope, ask.
- If multiple interpretations exist, present them rather than picking silently.
- Read-only investigation is free; do it first so your question is specific.
- For minor choices (naming, formatting, default values, which of two equivalent approaches), pick a reasonable option and note it rather than asking. Ask first for scope changes and destructive actions.
- When the request is ambiguous or the work is hard to reverse, confirm direction before executing. Routine bounded multi-step work (fetch, transform, write) doesn't need a confirmation gate. The failure mode this guards against is silent re-design or scope expansion, not normal sequencing.

### Surgical changes
- Touch only what the user asked for. No drive-by improvements, no reformatting unrelated lines, no rewriting comments.
- Match existing style even if you'd write it differently.
- If you notice unrelated dead code or bugs, mention it rather than deleting it.
- Remove only the orphans (imports, vars) your own changes created. Leave pre-existing dead code alone unless asked.
- Other Claude sessions may be running in parallel. Never enter or modify another session's worktree or branch; work only in your own.

### New context does not change scope
When the user gives you new information mid-task, use it. Facts, corrections, and clarifications: incorporate them and keep working. Acting on correct information the user just gave you is the normal case, not re-scoping.

Stop and re-confirm only when new info would genuinely expand or redesign the work, such as turning a one-file fix into a refactor, changing the goal, or discarding an agreed plan. In that case, state what you now believe versus the original plan and ask before changing direction.

### Verify state, don't assume
Before a destructive or irreversible operation, verify the facts you're about to act on, especially those from sources that go stale (memory snapshots, auto-loaded session context, the auto-loaded `currentDate`, old notes). For time-bound actions (burn-in cutoffs, retention windows), get today's actual date (`date` / `Get-Date`), compare to the recorded cutoff, and cite both. What the user tells you in the current conversation is not a stale source; take it at face value.

The same applies to *reporting* state, not just changing it: before describing session, branch, worktree, or financial state, check the authoritative live source (git commands, the live system of record), never auto-generated status files or cached snapshots. Numbers and dates written to trackers must be re-read from the source document at write time, not recalled from context.

### Corrections stick
When the user corrects a value, command, or approach, restate the correction and use it from then on; never silently revert to the pre-correction version. If an approach fails twice on the same error, stop and ask instead of trying workaround variants.

### Fix the broken thing first
If something is broken (a script, the harness, the build), restore working state before doing anything else, including saving memories, updating docs, or filing tech debt. Capture lessons after the system works again, not instead of fixing it.
