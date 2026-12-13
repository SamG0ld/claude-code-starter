# Performance Optimization

## Model Selection Strategy

Pick by tier, not version number. Use the latest model in each tier; check Anthropic's current model list for live IDs.

- **Opus** (default for real work): main interactive sessions, the hardest reasoning and long-horizon agentic work, and the pinned tier for the heavyweight agents.
- **Sonnet** (strong coding tier): code review, database work, TDD, general coding throughput.
- **Haiku** (cheap, fast worker tier): frequently-invoked worker agents and mechanical tasks.

Fable sits above Opus. Use it only when the user picks it; don't switch or delegate to it on your own.

No `fallbackModel` is configured, deliberately. A silent downgrade to Sonnet mid-task is worse than a clear failure, so an Opus outage should stop work rather than quietly change the model underneath it.

### Effort levels

Effort is separate from model choice. `/effort` accepts `low`, `medium`, `high`, `xhigh`, `max`, or `auto`. Persist a default in `settings.json`: per model under `modelSettings`, or with `effortLevel` for everything else. If work looks shallow, raise effort before adding instructions. Drop to `low` for mechanical work (renames, formatting, mass find-and-replace) where reasoning depth buys nothing.

### How this is applied

Models are pinned per-agent in each `.md` frontmatter (e.g. `model: sonnet`). Current tiering:
- **Opus**: security-reviewer, function-analyzer, adversarial-reviewer
- **Sonnet**: code-reviewer, design-reviewer, database-reviewer, semgrep-triager
- **Haiku**: semgrep-scanner

The main interactive session and the heavyweight agents both run Opus; nothing is pinned above it.

Precedence (per [Claude Code docs](https://code.claude.com/docs/en/agents.md#choose-a-model)): `CLAUDE_CODE_SUBAGENT_MODEL` env var, then per-call `model:` param, then agent frontmatter, then parent session model. Claude Code does not auto-downgrade subagents; tiering is explicit via frontmatter.

## Context

Prefer `/handoff`, then `/clear`, over compacting a long session. With an Obsidian vault configured, the next session loads the handoff by itself. The user gets a message at 40% and at 30% context remaining.

`/context` shows what is actually loaded and where it went. Reach for it when behavior degrades rather than guessing.

After two failed corrections on the same issue, the context holds more failed approaches than useful signal. Suggest `/handoff` and `/clear`, then a restart with a prompt that includes what was learned; that beats a third correction.

## Plan Mode

For complex or hard-to-reverse work, use Plan Mode to structure the approach and get sign-off before editing. Current models think adaptively, so there's no need for manual "think harder" prompting.
