# Agents

Custom agents live in `~/.claude/agents/`. Each pins a model in its frontmatter (see `performance.md`); pass `model:` on a call to override it.

| Agent | Model | Use for |
|-------|-------|---------|
| code-reviewer | Sonnet | A fresh review of a non-trivial diff |
| security-reviewer | Opus | Code that handles user input, login, credentials or sensitive data |
| database-reviewer | Sonnet | PostgreSQL schema, migration and query work |
| design-reviewer | Sonnet | Read-only UI and UX review in the browser |
| adversarial-reviewer | Opus | Stress-testing an important answer before acting on it (used by /challenge) |
| function-analyzer | Opus | Deep per-function analysis for a security audit |
| semgrep-scanner | Haiku | Running semgrep scans |
| semgrep-triager | Sonnet | Sorting semgrep findings into real and false |

Claude Code's built-in **Explore** (read-only search across many files) and **Plan** (implementation strategy) start cheaper than a custom agent, because they skip loading CLAUDE.md and git status.

## When delegating pays

Delegate large pieces of independent work that can run in parallel, work with noisy output where only the conclusion matters (test runs, scans, reading another codebase), and reviews that need someone who hasn't seen the reasoning. Keep everything else in the main session, especially debugging, edits that build on files already read, and anything a few tool calls would settle: a subagent starts without this context, and handing it the same task doesn't make the answer better. Agent teams cost more again, so use one only when the agents have to talk to each other.
