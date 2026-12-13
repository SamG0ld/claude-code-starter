# Learned Skills

This directory is symlinked from `~/.claude/skills/learned/` by the setup scripts. When you run `/learn` in a Claude Code session, extracted patterns are saved here as `.md` files and sync across machines via git.

Claude Code only advertises a folder's `SKILL.md`, not the files next to it. So `/learn` also regenerates a `SKILL.md` catalog here, which tells future sessions what lessons exist and when to read them.

## How it works

1. During a session, solve a non-trivial problem
2. Run `/learn` — Claude analyzes the session and extracts the pattern
3. A `.md` file is created here with the pattern, solution, and trigger conditions
4. `node config/scripts/generate-skill-catalog.js` rebuilds `SKILL.md` (run it yourself if you add or remove a file by hand)
5. Later sessions see the catalog and read the lesson that fits

If your fork is public, check lessons for personal or work details before pushing.

## File format

```markdown
# Pattern Name

**Extracted:** YYYY-MM-DD
**Context:** When this applies (one line; the catalog shows it)

## Problem
What went wrong or what was solved

## Solution
The technique/workaround/pattern

## When to Use
Trigger conditions
```
