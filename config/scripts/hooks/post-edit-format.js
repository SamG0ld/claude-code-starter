#!/usr/bin/env node
/**
 * PostToolUse Hook: Auto-format JS/TS files with Prettier after edits
 *
 * Cross-platform (Windows, macOS, Linux)
 *
 * Runs after Edit tool use. If the edited file is a JS/TS file, formats it with
 * Prettier. Fails silently if Prettier isn't available.
 *
 * WHY THIS DOES NOT USE `npx`
 * ---------------------------
 * It used to run `npx prettier --write`, and npx is a package RESOLVER, not a
 * binary. Measured 2026-08-25 on this machine, where no package.json, no local
 * node_modules and no global prettier exist:
 *
 *   npx prettier --version (nothing to do)   ~420 ms
 *   full hook via npx, warm                  ~500 ms
 *   full hook via npx, worst observed        13,882 ms and 21,406 ms
 *   direct prettier binary                     ~119 ms
 *
 * The multi-second cases are npx re-validating the package against the npm
 * registry. That is a NETWORK CALL on the critical path of a PostToolUse hook,
 * which blocks the turn loop -- so an edit could stall the session for 20
 * seconds because a registry lookup was slow. A hook must never reach the
 * network to do local work.
 *
 * So: resolve a real prettier binary, or do nothing. Never install, never fetch.
 *
 * RESOLUTION ORDER, and why
 *   1. node_modules/.bin/prettier, walking up from the EDITED FILE -- a project
 *      pins its own prettier version and config, and formatting a repo with the
 *      wrong version produces churn in files nobody touched.
 *   2. `prettier` on PATH -- a global install.
 *   3. An existing npx cache entry, used directly WITHOUT npx. This keeps the
 *      previous behaviour working on a machine that has no prettier of its own,
 *      at ~119 ms instead of ~500 ms, and degrades to "skip" rather than to a
 *      network fetch if the cache is cleared.
 *   4. Nothing -- skip silently. Formatting is a convenience, not a guarantee.
 *
 * The winner is cached in ~/.claude/state/prettier-path.json and revalidated
 * with existsSync on every run, so a cleared npx cache or an uninstalled
 * package self-heals to the next candidate instead of erroring every edit.
 *
 * NOTE: this hook is deliberately SYNCHRONOUS. Formatting asynchronously would
 * return faster, but a detached formatter finishing after the next Read would
 * hand back stale content, and the file-changed-on-disk race is worse than the
 * latency it saves.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const MAX_STDIN = 1024 * 1024; // 1MB limit
const FORMATTABLE = /\.(ts|tsx|js|jsx)$/;
const TIMEOUT_MS = 5000; // generous: no network is involved any more
const STATE_PATH = path.join(
  os.homedir(),
  ".claude",
  "state",
  "prettier-path.json",
);

/** Walk up from a directory looking for node_modules/.bin/prettier. */
function findProjectPrettier(startDir) {
  const binName = process.platform === "win32" ? "prettier.cmd" : "prettier";
  let dir = startDir;
  for (let i = 0; i < 25; i++) {
    const candidate = path.join(dir, "node_modules", ".bin", binName);
    try {
      if (fs.existsSync(candidate)) return { cmd: candidate, args: [] };
    } catch {
      /* unreadable dir, keep walking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** `prettier` already on PATH. */
function findPathPrettier() {
  const probe = process.platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(probe, ["prettier"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    })
      .split(/\r?\n/)[0]
      .trim();
    if (out && fs.existsSync(out)) return { cmd: out, args: [] };
  } catch {
    /* not on PATH */
  }
  return null;
}

/**
 * An npx cache entry, invoked directly. The directory name is a content hash,
 * so it must be discovered rather than hardcoded -- but this is a plain readdir
 * over a handful of entries, not an npx resolution.
 */
function findNpxCachedPrettier() {
  const root = path.join(os.homedir(), ".npm", "_npx");
  let entries;
  try {
    entries = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const candidate = path.join(
      root,
      entry,
      "node_modules",
      "prettier",
      "bin",
      "prettier.cjs",
    );
    try {
      if (fs.existsSync(candidate)) {
        return { cmd: process.execPath, args: [candidate] };
      }
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function readCached() {
  try {
    const { cmd, args } = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (typeof cmd !== "string" || !Array.isArray(args)) return null;
    // Revalidate: a cleared npx cache or removed package must fall through to
    // rediscovery rather than failing on every edit forever.
    const target = args.length ? args[0] : cmd;
    if (!fs.existsSync(target)) return null;
    return { cmd, args };
  } catch {
    return null;
  }
}

function writeCached(found) {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(found) + "\n", "utf8");
  } catch {
    /* a cache that cannot persist just means rediscovery next time */
  }
}

function resolvePrettier(filePath) {
  const project = findProjectPrettier(path.dirname(filePath));
  if (project) return project; // never cache: it is per-project

  const cached = readCached();
  if (cached) return cached;

  const found = findPathPrettier() || findNpxCachedPrettier();
  if (found) writeCached(found);
  return found;
}

let data = "";
process.stdin.setEncoding("utf8");

process.stdin.on("data", (chunk) => {
  if (data.length < MAX_STDIN) {
    data += chunk;
  }
});

process.stdin.on("end", () => {
  try {
    const input = JSON.parse(data);
    const filePath = input.tool_input?.file_path;

    if (filePath && FORMATTABLE.test(filePath) && fs.existsSync(filePath)) {
      const prettier = resolvePrettier(filePath);
      if (prettier) {
        try {
          execFileSync(
            prettier.cmd,
            [...prettier.args, "--write", "--", filePath],
            { stdio: ["pipe", "pipe", "pipe"], timeout: TIMEOUT_MS },
          );
        } catch {
          // Bad config, syntax error mid-edit, or a missing binary — the edit
          // already succeeded, so formatting failure must stay non-blocking.
        }
      }
    }
  } catch {
    // Invalid input — pass through
  }

  console.log(data);
});
