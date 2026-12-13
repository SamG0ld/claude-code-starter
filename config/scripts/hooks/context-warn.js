#!/usr/bin/env node
/**
 * Context Warn - Stop hook: tell the user when context is running low
 *
 * Cross-platform (Windows, macOS, Linux)
 *
 * Auto-compact is off on purpose: the workflow is /handoff, then /clear. This
 * shows one message at 40% context remaining and one at 30%, per session.
 *
 * Hooks don't receive the context percentage, so statusline.js writes it to a
 * temp file per session and this reads it (see ../lib/context-state.js).
 *
 * The message goes out as `systemMessage`, which only the user sees. Claude is
 * not told: a model that thinks it is short on context starts cutting corners.
 *
 * Limit: Stop fires when a turn ends, so one very long turn can pass a
 * threshold before the message appears.
 */

const { readStdinJson, output } = require("../lib/utils");
const { readContext, readWarned, writeWarned } = require("../lib/context-state");

const THRESHOLDS = [30, 40]; // percent remaining, lowest first

async function main() {
  const { session_id: sessionId } = await readStdinJson();
  const remaining = readContext(sessionId);
  if (remaining === null) return;

  const crossed = THRESHOLDS.find((t) => remaining <= t) ?? null;
  const warned = readWarned(sessionId);

  // Back above every threshold (after a manual /compact): start over.
  if (crossed === null) {
    if (warned !== null) writeWarned(sessionId, null);
    return;
  }
  if (warned !== null && warned <= crossed) return;

  writeWarned(sessionId, crossed);
  output({
    systemMessage: `${remaining}% context left. Good time to run /handoff, then /clear.`,
  });
}

main()
  .catch(() => {})
  // Exit only once stdout is flushed; pipes are asynchronous on Windows.
  .finally(() => process.stdout.write("", () => process.exit(0)));
