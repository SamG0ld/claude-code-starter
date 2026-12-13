#!/usr/bin/env node
/**
 * measure-prompt-budget.js
 *
 * Measures the fixed per-session prompt overhead this harness imposes: the
 * instruction files that always load, plus the name+description surface of
 * every advertised skill, agent, and command.
 *
 * What it cannot see: live MCP tool schemas. Those are negotiated at session
 * start and never touch disk. Cross-check the MCP line with `/context` in a
 * real session. This script reports the MCP *configuration* state instead --
 * whether tool definitions are deferred, and which servers opt out of that --
 * because that is what decides whether MCP costs ~names or ~full schemas.
 *
 * Usage:
 *   node config/scripts/measure-prompt-budget.js            # human table
 *   node config/scripts/measure-prompt-budget.js --json      # machine-readable
 *   node config/scripts/measure-prompt-budget.js --cwd DIR   # measure as if in DIR
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const {
  DEV_ROOTS,
  getClaudeDir,
  getHomeDir,
  getProjectRoot,
} = require("./lib/utils.js");

// Rough conversion. Real tokenization varies with content; treat as an estimate
// and use /context when an exact number matters.
const BYTES_PER_TOKEN = 4;

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const cwdFlag = args.indexOf("--cwd");
const targetCwd =
  cwdFlag !== -1 && args[cwdFlag + 1] ? args[cwdFlag + 1] : process.cwd();

function tokens(bytes) {
  return Math.round(bytes / BYTES_PER_TOKEN);
}

function sizeOf(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** Split YAML frontmatter from a markdown file. Returns { frontmatter, hasPaths }. */
function readFrontmatter(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return { frontmatter: "", hasPaths: false };
  }
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { frontmatter: "", hasPaths: false };
  return {
    frontmatter: match[1],
    hasPaths: /^paths:/m.test(match[1]),
  };
}

/**
 * The advertised cost of a skill/agent/command is its name + description, not
 * its body -- bodies load only on invocation.
 */
function advertisedBytes(filePath) {
  const { frontmatter } = readFrontmatter(filePath);
  if (!frontmatter) return 0;
  // Keep only the name/description keys and their wrapped continuation lines.
  // A continuation belongs to the current key only while we are inside one --
  // matching every indented line would sweep in unrelated block values.
  const keep = [];
  let inTargetKey = false;
  for (const rawLine of frontmatter.split(/\r?\n/)) {
    if (/^(name|description):/.test(rawLine)) {
      inTargetKey = true;
      keep.push(rawLine);
      continue;
    }
    if (/^\S/.test(rawLine)) {
      inTargetKey = false;
      continue;
    }
    if (inTargetKey && rawLine.trim()) keep.push(rawLine);
  }
  return Buffer.byteLength(keep.join("\n"), "utf8");
}

function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function listMarkdown(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- instructions

function measureInstructions(cwd) {
  const claudeDir = getClaudeDir();
  const always = [];
  const conditional = [];

  const add = (label, filePath) => {
    const bytes = sizeOf(filePath);
    if (!bytes) return;
    const { hasPaths } = readFrontmatter(filePath);
    (hasPaths ? conditional : always).push({ label, path: filePath, bytes });
  };

  add("user CLAUDE.md", path.join(claudeDir, "CLAUDE.md"));
  for (const f of listMarkdown(path.join(claudeDir, "rules"))) {
    add(`user rules/${path.basename(f)}`, f);
  }

  // Dev layer: the DEV_ROOT containing cwd, if any.
  const devRoot = DEV_ROOTS.find((root) => cwd.startsWith(root));
  if (devRoot) {
    add("dev CLAUDE.md", path.join(devRoot, "CLAUDE.md"));
    for (const f of listMarkdown(path.join(devRoot, ".claude", "rules"))) {
      add(`dev rules/${path.basename(f)}`, f);
    }
  }

  // Project layer.
  const projectRoot = getProjectRoot(cwd);
  if (projectRoot && projectRoot !== devRoot) {
    add("project CLAUDE.md", path.join(projectRoot, "CLAUDE.md"));
  }

  return { always, conditional };
}

// ---------------------------------------------------------------------- skills

function measureSkills() {
  const skillsDir = path.join(getClaudeDir(), "skills");
  let advertised = 0;
  let real = 0;
  let symlinked = 0;
  let missingFrontmatter = 0;
  const entries = [];

  for (const name of listDirs(skillsDir)) {
    const dir = path.join(skillsDir, name);
    const skillFile = path.join(dir, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;

    let isLink = false;
    try {
      isLink = fs.lstatSync(dir).isSymbolicLink();
    } catch {
      /* treat as real */
    }
    isLink ? symlinked++ : real++;

    const bytes = advertisedBytes(skillFile);
    if (bytes === 0) missingFrontmatter++;
    advertised += bytes;
    entries.push({ name, bytes, symlink: isLink });
  }

  entries.sort((a, b) => b.bytes - a.bytes);
  return {
    advertised,
    count: real + symlinked,
    real,
    symlinked,
    missingFrontmatter,
    top: entries.slice(0, 5),
  };
}

function measureFlatDir(subdir) {
  const dir = path.join(getClaudeDir(), subdir);
  const files = listMarkdown(dir);
  let advertised = 0;
  let bodies = 0;
  for (const f of files) {
    advertised += advertisedBytes(f);
    bodies += sizeOf(f);
  }
  return { count: files.length, advertised, bodies };
}

// ------------------------------------------------------------------------- mcp

/**
 * Reports MCP *configuration* only -- server names and deferral-relevant flags.
 * Never reads urls, headers, env values, or anything else that could carry a
 * credential.
 */
function measureMcpConfig() {
  const result = {
    servers: [],
    deferralEnabled: true,
    deferralDisabledBy: [],
    alwaysLoadServers: [],
  };

  const settingsPath = path.join(getClaudeDir(), "settings.json");
  let env = {};
  try {
    env = JSON.parse(fs.readFileSync(settingsPath, "utf8")).env || {};
  } catch {
    /* no settings */
  }

  const toolSearch = env.ENABLE_TOOL_SEARCH ?? process.env.ENABLE_TOOL_SEARCH;
  if (toolSearch === "false") {
    result.deferralEnabled = false;
    result.deferralDisabledBy.push("ENABLE_TOOL_SEARCH=false");
  }
  if (
    env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS ||
    process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
  ) {
    result.deferralEnabled = false;
    result.deferralDisabledBy.push(
      "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS set",
    );
  }
  if (env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_BASE_URL) {
    result.deferralDisabledBy.push(
      "ANTHROPIC_BASE_URL set (deferral drops if not first-party)",
    );
  }

  try {
    const config = JSON.parse(
      fs.readFileSync(path.join(getHomeDir(), ".claude.json"), "utf8"),
    );
    for (const [name, entry] of Object.entries(config.mcpServers || {})) {
      const alwaysLoad = entry && entry.alwaysLoad === true;
      if (alwaysLoad) result.alwaysLoadServers.push(name);
      result.servers.push({ name, alwaysLoad });
    }
  } catch {
    /* no user-scope config */
  }

  return result;
}

// ---------------------------------------------------------------------- report

function build() {
  const instructions = measureInstructions(targetCwd);
  const skills = measureSkills();
  const agents = measureFlatDir("agents");
  const commands = measureFlatDir("commands");
  const mcp = measureMcpConfig();

  const alwaysBytes = instructions.always.reduce((n, f) => n + f.bytes, 0);
  const conditionalBytes = instructions.conditional.reduce(
    (n, f) => n + f.bytes,
    0,
  );
  const fixedBytes =
    alwaysBytes + skills.advertised + agents.advertised + commands.advertised;

  return {
    measuredAt: new Date().toISOString(),
    cwd: targetCwd,
    machine: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    instructions,
    skills,
    agents,
    commands,
    mcp,
    totals: {
      alwaysBytes,
      conditionalBytes,
      fixedBytes,
      fixedTokensEstimate: tokens(fixedBytes),
    },
  };
}

function pad(str, width) {
  return String(str).padEnd(width);
}

function padLeft(str, width) {
  return String(str).padStart(width);
}

function printReport(r) {
  const line = (label, bytes) =>
    `  ${pad(label, 42)}${padLeft(bytes.toLocaleString(), 10)}${padLeft("~" + tokens(bytes).toLocaleString(), 10)}`;

  console.log(`\nPrompt budget — ${r.machine} (${r.platform})`);
  console.log(`cwd: ${r.cwd}\n`);
  console.log(
    `  ${pad("COMPONENT", 42)}${padLeft("BYTES", 10)}${padLeft("~TOKENS", 10)}`,
  );
  console.log("  " + "-".repeat(60));

  for (const f of r.instructions.always) console.log(line(f.label, f.bytes));
  console.log(line("skill index (name+description)", r.skills.advertised));
  console.log(line("agent frontmatter", r.agents.advertised));
  console.log(line("command frontmatter", r.commands.advertised));
  console.log("  " + "-".repeat(60));
  console.log(line("FIXED TOTAL", r.totals.fixedBytes));

  if (r.instructions.conditional.length) {
    console.log(
      "\n  Conditional (paths:-gated, loads on matching file touch):",
    );
    for (const f of r.instructions.conditional)
      console.log(line(f.label, f.bytes));
  }

  console.log(
    `\n  Skills: ${r.skills.count} advertised (${r.skills.real} real dirs, ${r.skills.symlinked} symlinks)`,
  );
  if (r.skills.missingFrontmatter) {
    console.log(
      `  WARNING: ${r.skills.missingFrontmatter} skill(s) have no name/description frontmatter`,
    );
  }
  console.log(`  Largest advertised skills:`);
  for (const s of r.skills.top) {
    console.log(
      `    ${pad(s.name, 40)}${padLeft(s.bytes, 6)} bytes${s.symlink ? "  (symlink)" : ""}`,
    );
  }

  console.log(
    `\n  Agents: ${r.agents.count} (bodies ${r.agents.bodies.toLocaleString()} bytes, load only on invocation)`,
  );
  console.log(
    `  Commands: ${r.commands.count} (bodies ${r.commands.bodies.toLocaleString()} bytes, load only on invocation)`,
  );

  console.log(`\n  MCP: ${r.mcp.servers.length} user-scope servers`);
  console.log(
    `  Tool definitions deferred: ${r.mcp.deferralEnabled ? "YES — MCP costs ~tool names only" : "NO — MCP costs full schemas"}`,
  );
  for (const reason of r.mcp.deferralDisabledBy) {
    console.log(`    ! ${reason}`);
  }
  if (r.mcp.alwaysLoadServers.length) {
    console.log(
      `    ! alwaysLoad=true (schemas forced into context): ${r.mcp.alwaysLoadServers.join(", ")}`,
    );
  }

  console.log(
    "\n  Note: MCP tool schemas are negotiated at session start and never touch",
  );
  console.log(
    "  disk, so they are not in the FIXED TOTAL above. Run /context in a live",
  );
  console.log("  session for the real MCP number.");

  // Deferral is the single largest hidden lever on MCP cost, and it drops
  // silently -- there is no per-server tool filter to fall back on. Measured:
  // one large server is ~527 tokens of names deferred, ~23,900 undeferred.
  // Report it loudly rather than as one more line in a table.
  // Trigger on deferralDisabledBy too, not just the boolean: ANTHROPIC_BASE_URL
  // records a reason WITHOUT flipping deferralEnabled (whether deferral survives
  // depends on the endpoint being first-party, which we cannot tell from here).
  // Checking only the boolean printed a reassuring "deferred: YES" and hid the
  // warning entirely in exactly the Bedrock case this is meant to catch.
  if (
    !r.mcp.deferralEnabled ||
    r.mcp.deferralDisabledBy.length ||
    r.mcp.alwaysLoadServers.length
  ) {
    const certain = !r.mcp.deferralEnabled || r.mcp.alwaysLoadServers.length;
    console.log("\n  " + "!".repeat(60));
    console.log(
      `  ! WARNING: MCP tool definitions ${certain ? "are NOT fully deferred" : "may not be deferred"}.`,
    );
    console.log(
      `  ! ${certain ? "Full tool schemas are loading" : "Full tool schemas may be loading"} into every session. For a large`,
    );
    console.log(
      "  ! server that can be ~23,900 tokens instead of ~527. Claude Code",
    );
    console.log(
      "  ! has no per-server tool filter, so the only fix is restoring deferral:",
    );
    for (const reason of r.mcp.deferralDisabledBy) {
      console.log(`  !   - ${reason}`);
    }
    if (r.mcp.alwaysLoadServers.length) {
      console.log(
        `  !   - alwaysLoad=true in ~/.claude.json: ${r.mcp.alwaysLoadServers.join(", ")}`,
      );
    }
    console.log("  " + "!".repeat(60));
  }
  console.log("");
}

const report = build();
if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  printReport(report);
}
