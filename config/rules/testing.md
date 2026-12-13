---
description: Test coverage target, tests first, and what to do when a test fails
paths:
  - "**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,rb,java,php,cs,swift,kt,sql,sh,ps1}"
---

# Testing

- Cover at least 80%, across unit tests, integration tests (API endpoints, database operations) and end-to-end tests for critical user flows.
- Write the test first and watch it fail, then write the smallest change that makes it pass, then refactor. A bug fix starts with a test that reproduces the bug.
- When a test fails, check isolation and mocks, then fix the code, not the test, unless the test itself is wrong.
