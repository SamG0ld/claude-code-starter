/**
 * Per-session context readings, shared by statusline.js (writer) and
 * hooks/context-warn.js (reader). One small file per session in the temp folder.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

function stateFile(sessionId, kind) {
  const safe = String(sessionId || "").replace(/[^\w-]/g, "");
  return safe ? path.join(os.tmpdir(), `claude-context-${safe}.${kind}.json`) : null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {
    /* a missed reading only delays the warning */
  }
}

/** Percent of context remaining, or null if there is no reading. */
function readContext(sessionId) {
  const data = readJson(stateFile(sessionId, "pct"));
  return data && Number.isFinite(data.remaining) ? data.remaining : null;
}

function writeContext(sessionId, remaining) {
  writeJson(stateFile(sessionId, "pct"), { remaining });
}

/** Lowest threshold already shown in this session, or null. */
function readWarned(sessionId) {
  const data = readJson(stateFile(sessionId, "warned"));
  return data && Number.isFinite(data.threshold) ? data.threshold : null;
}

function writeWarned(sessionId, threshold) {
  writeJson(stateFile(sessionId, "warned"), { threshold });
}

module.exports = { readContext, writeContext, readWarned, writeWarned };
