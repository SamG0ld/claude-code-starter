---
description: Write a structured handoff note capturing current state, what was tried, what failed, and the next step. Use when ending a session mid-task, before /clear or a rewind, when context is filling up during unfinished work, or when the user says they are stopping for now, switching machines, or picking this up later.
argument-hint: "[reason for the handoff]"
---

# Handoff Command

Write down what the next session needs, so it can continue without this conversation.

**Reason (optional):** $ARGUMENTS

## Where it goes

Append the entry to the end of `Development/<project>/Handoffs.md` in the Obsidian vault, using the Obsidian MCP (`write_note` with `mode: "append"`). `<project>` is the folder the session-start hook loaded from. Create the note if it doesn't exist.

If no vault is configured (`OBSIDIAN_VAULT` is unset), print the entry in the chat instead and tell the user to paste it into the next session, since nothing will load it automatically. The rest of this section then doesn't apply.

The session-start hook finds the latest entry by the date in its heading and loads it automatically after `/clear`, so:

- Start the entry with exactly `## YYYY-MM-DD — short title`, using today's real date.
- Begin the appended text with a blank line and end it with a newline. The append adds no line break of its own, and a heading stuck to the previous line is never found.
- Use `###` for the sections inside it.
- Keep the whole entry under about 5,000 characters. Longer entries are cut when they load. Put detail in its own note and link to it.

## What to write

```markdown
## YYYY-MM-DD — short title

### Context
[What was being worked on, and why]

### What Was Tried
- [Approach]: [worked / failed / partial]

### What Worked
- [Changes, commits, discoveries]

### What Didn't Work
- [Failed approaches and WHY they failed]

### Current State
- [Where things stand, uncommitted changes, running processes]

### Next Steps
- [Recommended next actions and open questions]

### Key Files
- [Files central to this work]
```

Leave out sections with nothing to say. Check state with live commands (git, running processes) before writing it down.

When it's saved to the vault, tell the user it's ready and that they can `/clear`. The next session will load it.
