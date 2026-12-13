---
description: Extract reusable patterns from this session and save them as learned skills. Use after solving a non-trivial problem, finding a workaround for a tool or API quirk, or landing a debugging technique worth keeping. Prefer this over auto memory when the lesson should follow the user to their other machine, since learned skills sync via git and auto memory does not.
---

# /learn - Extract Reusable Patterns

Analyze the current session and extract any patterns worth saving as skills.

## Trigger

Run `/learn` at any point during a session when you've solved a non-trivial problem.

## What to Extract

Look for:

1. **Error Resolution Patterns**
   - What error occurred?
   - What was the root cause?
   - What fixed it?
   - Is this reusable for similar errors?

2. **Debugging Techniques**
   - Non-obvious debugging steps
   - Tool combinations that worked
   - Diagnostic patterns

3. **Workarounds**
   - Library quirks
   - API limitations
   - Version-specific fixes

4. **Project-Specific Patterns**
   - Codebase conventions discovered
   - Architecture decisions made
   - Integration patterns

## Output Format

Create a skill file at `~/.claude/skills/learned/[pattern-name].md`:

```markdown
# [Descriptive Pattern Name]

**Extracted:** [Date]
**Context:** [One line on when this applies. The catalog shows it]

## Problem
[What problem this solves - be specific]

## Solution
[The pattern/technique/workaround]

## Example
[Code example if applicable]

## When to Use
[Trigger conditions - what should activate this skill]
```

## Process

1. Review the session for extractable patterns
2. Identify the most valuable/reusable insight
3. Draft the skill file
4. Ask user to confirm before saving
5. Save to `~/.claude/skills/learned/`
6. Update the catalog so future sessions can find it: run `node config/scripts/generate-skill-catalog.js` in your clone of this repo (`~/.claude/skills/learned/` links into it)

## Notes

- Simple facts and preferences belong in native auto-memory (`~/.claude/projects/<project>/memory/`), not here. /learn is for reusable techniques worth syncing across machines via git.
- Don't extract trivial fixes (typos, simple syntax errors)
- Don't extract one-time issues (specific API outages, etc.)
- Focus on patterns that will save time in future sessions
- Keep skills focused - one pattern per skill
