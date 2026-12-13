---
description: Code style (match the surrounding code, input validation, error handling)
paths:
  - "**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,rb,java,php,cs,swift,kt,sql,sh,ps1}"
---

# Coding Style

Write code that reads like the code around it. Match its naming, structure, idioms and comment density, even if you'd do it differently.

- Validate input from outside (users, APIs, files) where it enters, before trusting it.
- Handle errors at the boundary: catch, log with context, and show a clear message rather than a raw stack trace.
