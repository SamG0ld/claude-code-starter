#!/usr/bin/env node
/**
 * Tests for the hook scripts and the settings merge.
 *
 * Plain node + assert; prints a per-test line and exits non-zero on any failure.
 *   Run:  node config/scripts/test-hooks.js
 *
 * Everything runs against temporary folders. The one exception only reads: it
 * checks the session-start output for every project folder in the real vault, and
 * is skipped on a machine without one.
 *
 * Not deployed by setup (see the note in test-project-root.js).
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const HOOKS = path.join(__dirname, "hooks");

let passed = 0;
const failures = [];
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}
function section(title) {
  tests.push({ title });
}

function withTmp(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ccs-hooks-"));
  const cleanup = () => fs.rmSync(base, { recursive: true, force: true });
  let result;
  try {
    result = fn(base);
  } catch (err) {
    cleanup();
    throw err;
  }
  if (result && typeof result.then === "function") return result.finally(cleanup);
  cleanup();
  return result;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// ===========================================================================
section("session-start.js");
// ===========================================================================

const {
  buildContext,
  findLatestHandoff,
  listOpenItems,
} = require("./hooks/session-start");
const { getVaultPath } = require("./lib/obsidian");

const firstLine = (text) => text.split("\n")[0];

test("file running oldest to newest: picks the last entry", () => {
  const text = "# Handoffs\n\n## 2026-01-01 — a\nx\n\n## 2026-02-01 — b\ny\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — b\ny");
});

test("file running newest to oldest: picks the first entry", () => {
  const text = "## 2026-02-01 — b\ny\n\n---\n\n## 2026-01-01 — a\nx\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — b\ny");
});

test("tie, oldest to newest: last one wins", () => {
  const text = "## 2026-01-01 — a\n\n## 2026-02-01 — b\n\n## 2026-02-01 — c\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — c");
});

test("tie, newest to oldest: first one wins", () => {
  const text = "## 2026-02-01 — c\n\n## 2026-02-01 — b\n\n## 2026-01-01 — a\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — c");
});

test("every entry on one day: last one wins, since /handoff appends", () => {
  const text = "## 2026-02-01 — b\n\n## 2026-02-01 — c\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — c");
});

test("newer entry appended to a newest-first file is found", () => {
  const text =
    "## 2026-02-01 — b\n\n## 2026-01-01 — a\n\n## 2026-03-01 — new\nz\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-03-01 — new\nz");
});

test("dates inside code fences are ignored", () => {
  const text =
    "## 2026-01-01 — a\n\n````md\n```\n## 2027-01-01 — example\n```\n````\ntail\n";
  const entry = findLatestHandoff(text);
  assert.strictEqual(firstLine(entry), "## 2026-01-01 — a");
  assert.ok(entry.endsWith("tail"));
});

test("undated sub-headings stay part of the entry", () => {
  const text = "## 2026-01-01 — a\n## Context\nx\n## Next\ny\n";
  assert.ok(findLatestHandoff(text).endsWith("## Next\ny"));
});

test("a heading that only mentions a date isn't an entry", () => {
  const text =
    "## 2026-01-01 — a\nx\n## Deadline 2026-06-30\ny\n\n## 2026-02-01 — b\nz\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — b\nz");
  const onlyFirst = text.slice(0, text.indexOf("## 2026-02-01"));
  assert.ok(findLatestHandoff(onlyFirst).endsWith("## Deadline 2026-06-30\ny"));
});

test("future dates are ignored", () => {
  const text = "## 2026-01-01 — a\nx\n\n## 2999-01-01 — plan\ny\n";
  assert.strictEqual(firstLine(findLatestHandoff(text)), "## 2026-01-01 — a");
});

test("dates later in the heading work when no heading starts with one", () => {
  const text = "## Handoff — 2026-01-01\nx\n\n## Handoff — 2026-02-01\ny\n";
  assert.strictEqual(findLatestHandoff(text), "## Handoff — 2026-02-01\ny");
});

test("a dated level 1 heading is used when no level 2 heading has a date", () => {
  const text = "# Handoff — 2026-09-05 (launch day)\n\n## Context\nx\n";
  assert.strictEqual(
    firstLine(findLatestHandoff(text)),
    "# Handoff — 2026-09-05 (launch day)",
  );
});

test("Windows line endings work", () => {
  const text = "## 2026-01-01 — a\r\nx\r\n\r\n## 2026-02-01 — b\r\ny\r\n";
  assert.strictEqual(findLatestHandoff(text), "## 2026-02-01 — b\ny");
});

test("no dated handoff: falls back to Status.md", () =>
  withTmp((dir) => {
    write(path.join(dir, "Handoffs.md"), "# Handoffs\n\nNothing yet.\n");
    write(path.join(dir, "Status.md"), "---\na: b\n---\n# Status\nGoing well.\n");
    const out = buildContext(dir);
    assert.ok(out.includes("### Status\n# Status\nGoing well."));
    assert.ok(!out.includes("Latest Handoff"));
  }));

test("empty project folder gives no output", () =>
  withTmp((dir) => assert.strictEqual(buildContext(dir), "")));

test("oversized entries are cut, marked, and stay under the cap", () =>
  withTmp((dir) => {
    const long = "word ".repeat(30) + "\n";
    write(path.join(dir, "Focus.md"), long.repeat(20));
    write(path.join(dir, "Handoffs.md"), "## 2026-01-01 — big\n" + long.repeat(200));
    const items = `- [ ] ${long}`.repeat(50);
    write(path.join(dir, "Bugs.md"), `## Open\n\n${items}`);
    write(path.join(dir, "Tech Debt.md"), `## Open\n\n${items}`);
    const out = buildContext(dir);
    assert.ok(out.length <= 9000, `length ${out.length}`);
    assert.ok(
      out.includes(`truncated, full entry at ${path.join(dir, "Handoffs.md")}`),
    );
    assert.ok(out.includes("### Open Bugs"));
    assert.ok(out.includes("### Full Notes"));
  }));

test("open items: first lines only, finished ones skipped", () => {
  const text =
    "# Bugs\n\n## Open\n\n- [ ] **One** broke\n  - detail\n- [x] done\n- ~~gone~~\n- Two\n\n## Resolved\n\n- Three\n";
  assert.deepStrictEqual(listOpenItems(text), ["One broke", "Two"]);
});

test("open items: a heading is an item or a group label, depending on what's under it", () => {
  const text =
    "## Open\n\n### Functional\n- **One** — broke\n- Two\n\n### No defenses yet\n- **Status:** started\n- plain detail\n\n### Only prose\nText.\n\n### ~~Done~~\nText.\n";
  assert.deepStrictEqual(listOpenItems(text), [
    "One — broke",
    "Two",
    "No defenses yet",
    "Only prose",
  ]);
});

test("real vault: every project stays under the cap and shows its newest handoff", () => {
  const vault = getVaultPath();
  const dev = vault && path.join(vault, "Development");
  if (!dev || !fs.existsSync(dev)) return;
  for (const entry of fs.readdirSync(dev, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(dev, entry.name);
    const out = buildContext(dir);
    assert.ok(out.length <= 9000, `${entry.name}: ${out.length} characters`);
    const file = path.join(dir, "Handoffs.md");
    if (!fs.existsSync(file)) continue;
    const dates = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^##? .*\d{4}-\d{2}-\d{2}/.test(l))
      .map((l) => l.match(/\d{4}-\d{2}-\d{2}/)[0]);
    if (!dates.length) continue;
    const shown = out.match(/### Latest Handoff\n(.*)/);
    assert.ok(shown, `${entry.name}: no handoff shown`);
    assert.ok(
      shown[1].includes(dates.sort().pop()),
      `${entry.name}: showed "${shown[1]}"`,
    );
  }
});

// ===========================================================================
section("context-warn.js and statusline.js");
// ===========================================================================

/** Run a script with JSON on stdin and the temp folder redirected. */
function run(script, input, { env = {}, tmp } = {}) {
  const tmpEnv = tmp ? { TMPDIR: tmp, TEMP: tmp, TMP: tmp } : {};
  const result = spawnSync(process.execPath, [script], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    env: { ...process.env, ...tmpEnv, ...env },
    encoding: "utf8",
  });
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** A home folder laid out the way setup installs it. */
function installHome(home) {
  const claude = path.join(home, ".claude");
  const scripts = path.join(claude, "scripts");
  fs.mkdirSync(claude, { recursive: true });
  fs.copyFileSync(
    path.join(REPO, "config", "statusline.js"),
    path.join(claude, "statusline.js"),
  );
  for (const dir of ["hooks", "lib"]) {
    fs.cpSync(path.join(__dirname, dir), path.join(scripts, dir), {
      recursive: true,
    });
  }
  return {
    statusline: path.join(claude, "statusline.js"),
    hook: (name) => path.join(scripts, "hooks", name),
  };
}

test("each warning shows once, separately for two sessions", () =>
  withTmp((base) => {
    const installed = installHome(path.join(base, "home"));
    const turn = (session, remaining) => {
      const status = run(
        installed.statusline,
        {
          session_id: session,
          workspace: { current_dir: base },
          context_window: {
            remaining_percentage: remaining,
            used_percentage: 100 - remaining,
          },
        },
        { tmp: base },
      );
      assert.ok(status.includes(`ctx:${remaining}%`), status);
      const out = run(
        installed.hook("context-warn.js"),
        { session_id: session },
        { tmp: base },
      );
      return out ? JSON.parse(out).systemMessage : null;
    };
    assert.strictEqual(turn("a", 41), null);
    assert.match(turn("a", 40), /^40% context left/);
    assert.strictEqual(turn("a", 35), null);
    assert.match(turn("b", 39), /^39% context left/);
    assert.match(turn("a", 30), /^30% context left/);
    assert.strictEqual(turn("a", 12), null);
    assert.match(turn("c", 22), /^22% context left/, "both crossed at once");
    assert.strictEqual(turn("c", 21), null);
    assert.strictEqual(turn("a", 80), null);
    assert.match(turn("a", 38), /^38% context left/, "starts over after /compact");
  }));

test("the warning never speaks to Claude, and stays quiet without a reading", () =>
  withTmp((base) => {
    const hook = path.join(HOOKS, "context-warn.js");
    assert.strictEqual(run(hook, { session_id: "nope" }, { tmp: base }), "");
    assert.strictEqual(run(hook, {}, { tmp: base }), "");
    assert.strictEqual(run(hook, "not json", { tmp: base }), "");
    write(path.join(base, "claude-context-x.pct.json"), '{"remaining":20}');
    const out = JSON.parse(run(hook, { session_id: "x" }, { tmp: base }));
    assert.deepStrictEqual(Object.keys(out), ["systemMessage"]);
  }));

// ===========================================================================
section("block-credential-output.js");
// ===========================================================================

const CREDENTIAL_HOOK = path.join(HOOKS, "block-credential-output.js");
const { findExposure } = require("./hooks/block-credential-output");

const BLOCKED = {
  Bash: [
    // From review
    "sed -n '1,40p' .env",
    "awk '{print}' .env",
    "grep -v '^#' .env",
    "grep '' .env",
    "grep -n . api/.env",
    "sort .env",
    "find . -name .env -exec cat {} ;",
    "cat .env | grep -v KEY",
    "set",
    "export -p",
    "declare -x",
    "nice printenv",
    "sudo --user deploy printenv",
    "docker run --rm img env",
    "docker compose run api env",
    "ssh host <<'EOF'\ncd /srv\ncat .env\nEOF",
    "bash <<'EOF'\ngit remote -v\nEOF",
    "git commit -m \"$(cat <<'EOF'\nfix: don't\nEOF\n)\" && git remote -v",
    "psql postgres://u:pass@db.example.com/app",
    "DATABASE_URL=postgres://u:pass@db.example.com/app node x.js",
    "redis-cli -u redis://:pass@cache.example.com",
    "git clone https://0123456789abcdef0123456789abcdef01234567@github.com/a/b",
    "git remote -vv",
    "ssh prod 'bash -s' <<'EOF'\nprintenv\nEOF",
    "grep API_KEY .env",
    "echo $GITHUB_TOKEN",
    "echo \"token: ${GITHUB_TOKEN}\"",
    "printenv >&2",
    // Original set
    // May spec
    "git remote -v",
    "git remote get-url origin",
    "git config --list",
    "cat .env",
    "printenv",
    "git clone https://x:ghp_abc123@github.com/foo/bar",
    "git clone https://ghp_abc123@github.com/foo/bar",
    // Forms a deny rule misses
    "/usr/bin/git remote -v",
    "git -C /some/repo remote -v",
    "git --no-pager -c a=b remote show origin",
    "git remote --verbose",
    'bash -c "git remote -v"',
    "zsh -lc 'cd x && printenv'",
    'eval "git remote -v"',
    "sudo -u deploy cat /srv/app/.env",
    "env FOO=1 git remote -v",
    "FOO=1 git remote -v",
    "ls | xargs -n 1 git remote get-url",
    "ssh -i key host 'docker exec -it api printenv'",
    "docker exec api env",
    "docker compose exec -T api printenv",
    // Chains, substitutions and other shells' syntax
    "cd x && git status; git remote -v",
    "git status\ngit remote -v",
    'echo "$(git remote -v)"',
    "X=`git remote get-url origin`",
    "if true; then printenv; fi",
    "(cd x; printenv)",
    "printenv 2>/dev/null",
    "env | sort",
    "env | grep -i path",
    "env -u FOO",
    "printenv GITHUB_TOKEN",
    // Other readers
    "git config -l",
    "git config --global --list --show-origin",
    "git config remote.origin.url",
    "git config --get remote.origin.url",
    "git config get remote.origin.url",
    "git config --get-regexp url",
    "git ls-remote --get-url",
    "cat .git/config",
    "cat api/.env.local",
    "head -n 3 config/prod.env",
    "cat .env*",
    "cat < .env",
    'cat "my app/.env"',
    "cat .env | head -2",
    // The marker only counts as a real trailing comment
    'echo "# allow-cred"; git remote -v',
    "git remote -v '# allow-cred'",
    "# allow-cred\ngit remote -v",
  ],
  PowerShell: [
    // From review
    "if(Test-Path .env){Get-Content .env}",
    "if ($x) { git status } else { git remote -v }",
    "try { git remote -v } catch {}",
    "1..2 | % { git remote -v }",
    "$r = git remote get-url origin; $r",
    "$r=git remote get-url origin",
    "cmd /c \"type .env\"",
    "cmd /c \"git remote -v & dir\"",
    "iex 'git remote -v'",
    "Get-Item env:*",
    "Write-Output $env:GITHUB_TOKEN",
    "1 | ForEach-Object { Get-Content .env }",
    // Original set
    "git remote -v",
    "Get-Content .env",
    "gc C:\\app\\.env",
    "type .env",
    "Get-ChildItem env:",
    "dir Env:",
    "gci env: | Sort-Object Name",
    "& 'C:\\Program Files\\Git\\cmd\\git.exe' remote -v",
    "Set-Location x; git remote get-url origin",
    'powershell -NoProfile -Command "git remote -v"',
    "cmd /c type .env",
  ],
};

const ALLOWED = {
  Bash: [
    // From review
    "gh pr create --title x --body \"$(cat <<'EOF'\n1) first :)\n2) runs `git remote -v`, then `printenv`\nEOF\n)\"",
    "gh pr create --body 'Use https://user:pass@host.example.com for basic auth'",
    "cat <<\\EOF > notes.md\nprintenv\nEOF",
    "cat > run.sh <<'EOF'\ncat .env\nEOF",
    "ssh host 'cat > x.sh' <<'EOF'\nprintenv\nEOF",
    "sed 's/=.*/=***/' .env",
    "sed -i '' 's/A=1/A=2/' .env",
    "awk -F= '{print $1}' .env",
    "grep -c . .env",
    "grep -q '^API_KEY=' .env && echo set",
    "grep -oE '^[A-Z_]+' .env",
    "ssh host env | grep -v -i secret",
    "bash -c 'env' | cut -d= -f1",
    "cat .env >/dev/null && echo readable",
    "git remote get-url origin >/dev/null 2>&1 || echo none",
    "set -euo pipefail",
    "export FOO=1",
    "command -v printenv",
    "cmds=(env printenv)",
    "git remote show",
    "git config --unset remote.origin.url",
    "git config --get-regexp '^alias'",
    "cat src/app.env.ts types/.env.d.ts",
    "docker run -e FOO=1 --name env img node x.js",
    "DATABASE_URL=postgres://postgres:postgres@localhost:5432/test npm test",
    "pytest --db postgres://app:app@db:5432/test",
    "find . -name .env",
    "echo $((1<<2))",
    "echo $GITHUB_TOKEN | docker login -u x --password-stdin ghcr.io",
    "echo \"API_TOKEN=$API_TOKEN\" >> .env",
    "for key in a b; do echo $key; done",
    "echo \"${GITHUB_TOKEN:+set}\"",
    "grep NODE_ENV .env",
    "cp .env .env.bak",
    // Original set
    "git status",
    "git remote",
    "git remote prune origin",
    "git remote set-url origin https://github.com/foo/bar",
    "git config user.name",
    "git config remote.origin.url https://github.com/foo/bar",
    "git log --oneline -3",
    "docker logs my-api",
    "env | grep -v -i secret",
    "env | cut -d= -f1 | sort",
    "printenv PATH",
    "env FOO=1 node app.js",
    "cat .env.example",
    "cat environment.ts",
    "cut -d= -f1 .env",
    "cp .env.example .env",
    "cat a.txt > .env",
    "source .env && npm start",
    "docker run --env-file .env app",
    // Text that mentions a command isn't that command
    'git grep "git remote -v"',
    "grep -rn 'printenv' docs | head",
    'git commit -m "fix: block git remote -v; printenv"',
    "git commit -m 'docs: https://user:pass@host example'",
    "cat <<'EOF' > notes.md\ngit remote -v\nprintenv\nEOF",
    "echo hi # git remote -v",
    "timeout 5 grep -r env src",
    "git push https://x:$TOKEN@github.com/foo/bar",
  ],
  PowerShell: [
    // From review
    "git commit -m @'\nfix: don't leak\n\ngit remote -v\n'@",
    "$x = Get-Content package.json",
    "$h = @{ a = 1 }; node x.js",
    "if ($env:FOO) { git status }",
    "git remote get-url origin > $null",
    // Original set
    "git status",
    "Get-Content .env.example",
    "Get-ChildItem C:\\env",
    "gci env: | Select-Object Name",
    "$env:FOO = 'x'; node app.js",
    "Write-Host 'git remote -v'",
  ],
};

for (const shell of ["Bash", "PowerShell"]) {
  test(`${shell}: blocks ${BLOCKED[shell].length} commands that print credentials`, () => {
    const missed = BLOCKED[shell].filter((c) => !findExposure(c, shell));
    assert.deepStrictEqual(missed, []);
  });
  test(`${shell}: allows ${ALLOWED[shell].length} safe commands`, () => {
    const wrong = ALLOWED[shell].filter((c) => findExposure(c, shell));
    assert.deepStrictEqual(wrong, []);
  });
}

function credentialHook(command, home, shell = "Bash") {
  const out = run(
    CREDENTIAL_HOOK,
    { tool_name: shell, tool_input: { command } },
    { env: { HOME: home, USERPROFILE: home } },
  );
  return out ? JSON.parse(out).hookSpecificOutput : null;
}
const bypassLog = (home) => path.join(home, ".claude", "logs", "hook-bypass.log");

test("a blocked command is denied, without mentioning the override", () =>
  withTmp((home) => {
    const result = credentialHook("git remote -v", home);
    assert.strictEqual(result.hookEventName, "PreToolUse");
    assert.strictEqual(result.permissionDecision, "deny");
    assert.ok(!/allow-cred/.test(result.permissionDecisionReason));
    assert.ok(!fs.existsSync(bypassLog(home)));
    assert.strictEqual(credentialHook("git status", home), null);
    assert.strictEqual(run(CREDENTIAL_HOOK, "not json"), "");
  }));

test("# allow-cred asks the user, and logs it without the command", () =>
  withTmp((home) => {
    const command =
      "API_KEY=hunter2 git clone https://x:ghp_abc123@github.com/foo/bar # allow-cred";
    assert.strictEqual(credentialHook(command, home).permissionDecision, "ask");
    const logged = fs.readFileSync(bypassLog(home), "utf8");
    assert.match(logged, /block-credential-output ASK exposes="a URL with a login in it"/);
    assert.ok(!/ghp_abc123|hunter2|clone/.test(logged), logged);
    for (const [cmd, shell] of [
      ["cat .env # allow-cred", "Bash"],
      ["git remote -v <# allow-cred #>", "PowerShell"],
      ["git remote -v # allow-cred", "PowerShell"],
    ]) {
      assert.strictEqual(credentialHook(cmd, home, shell).permissionDecision, "ask");
    }
    assert.strictEqual(credentialHook("git status # allow-cred", home), null);
  }));

// ===========================================================================
section("merge-hooks-settings.js");
// ===========================================================================

const MERGE = path.join(__dirname, "merge-hooks-settings.js");

function merge(home, ...args) {
  const result = spawnSync(process.execPath, [MERGE, REPO, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8",
  });
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout;
}

test("keeps per-machine settings, adds shared rules, and is repeatable", () =>
  withTmp((home) => {
    const file = path.join(home, ".claude", "settings.json");
    const before = {
      model: "opus",
      enabledPlugins: { "x@y": true },
      modelSettings: { m: { effortLevel: "high" } },
      env: { LOCAL_ONLY: "1" },
      permissions: {
        allow: ["Bash(ls:*)"],
        deny: ["Bash(rm -rf /)", hooksConfig.permissions.deny[0]],
        defaultMode: "auto",
      },
    };
    write(file, JSON.stringify(before));
    merge(home);
    const first = fs.readFileSync(file, "utf8");
    const after = JSON.parse(first);

    for (const key of ["model", "enabledPlugins", "modelSettings"]) {
      assert.deepStrictEqual(after[key], before[key], key);
    }
    assert.strictEqual(after.env.LOCAL_ONLY, "1");
    assert.deepStrictEqual(after.attribution, hooksConfig.attribution);
    assert.deepStrictEqual(after.permissions.allow, before.permissions.allow);
    assert.strictEqual(after.permissions.defaultMode, "auto");
    assert.strictEqual(after.permissions.deny[0], "Bash(rm -rf /)");
    for (const kind of ["deny", "ask"]) {
      const rules = after.permissions[kind] || [];
      for (const rule of hooksConfig.permissions[kind] || []) {
        assert.strictEqual(rules.filter((r) => r === rule).length, 1, rule);
      }
    }
    merge(home);
    assert.strictEqual(fs.readFileSync(file, "utf8"), first);
  }));

test("works on a machine with no settings yet", () =>
  withTmp((home) => {
    merge(home);
    const after = JSON.parse(
      fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"),
    );
    assert.deepStrictEqual(after.permissions, hooksConfig.permissions);
  }));

test("dry run names the new rules and writes nothing", () =>
  withTmp((home) => {
    const out = merge(home, "--dry-run");
    assert.ok(out.includes(hooksConfig.permissions.deny[0]), out);
    assert.ok(!fs.existsSync(path.join(home, ".claude")));
  }));

test("setup.sh shows the settings preview in a dry run", () => {
  const setup = fs.readFileSync(path.join(REPO, "setup.sh"), "utf8");
  assert.ok(!/--dry-run\s*>\s*\/dev\/null/.test(setup));
});

// ===========================================================================
section("generate-skill-catalog.js");
// ===========================================================================

const lessonsIn = (dir) =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "SKILL.md" && f !== "README.md");

function assertCatalog(dir) {
  const entries = lessonsIn(dir);
  const catalog = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  const missing = entries.filter((e) => !catalog.includes(`| \`${e}\` |`));
  assert.deepStrictEqual(missing, [], "re-run generate-skill-catalog.js");
  const rows = catalog.match(/^\| `/gm) || [];
  assert.strictEqual(rows.length, entries.length, "catalog lists something that's gone");
}

test("builds a catalog of the lessons, and removes it when there are none", () =>
  withTmp((dir) => {
    const script = path.join(__dirname, "generate-skill-catalog.js");
    const generate = () => {
      const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
      assert.strictEqual(result.status, 0, result.stderr);
    };
    write(path.join(dir, "README.md"), "# Learned Skills\n");
    generate();
    assert.ok(!fs.existsSync(path.join(dir, "SKILL.md")));

    write(path.join(dir, "a.md"), "# First: detail\n\n**Context:** x | y\n");
    write(path.join(dir, "b.md"), "# Second\n");
    generate();
    assertCatalog(dir);
    const catalog = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    assert.match(catalog, /Topics: First; Second\./);
    assert.ok(catalog.includes("| `a.md` | x \\| y |"), catalog);

    fs.rmSync(path.join(dir, "a.md"));
    fs.rmSync(path.join(dir, "b.md"));
    generate();
    assert.ok(!fs.existsSync(path.join(dir, "SKILL.md")));
  }));

test("this repo's catalog lists every lesson", () => {
  const dir = path.join(REPO, "config", "skills", "learned");
  if (lessonsIn(dir).length) assertCatalog(dir);
});

// ===========================================================================
section("settings.hooks.json");
// ===========================================================================

const hooksConfig = JSON.parse(
  fs.readFileSync(path.join(REPO, "config", "settings.hooks.json"), "utf8"),
);
const hookCommands = Object.values(hooksConfig.hooks)
  .flat()
  .flatMap((group) => group.hooks.map((h) => h.command));

test("every hook script it names exists", () => {
  assert.ok(hookCommands.length > 0);
  for (const command of hookCommands) {
    const name = command.match(/scripts\/hooks\/([\w-]+\.js)/);
    assert.ok(name, `unexpected command: ${command}`);
    assert.ok(fs.existsSync(path.join(HOOKS, name[1])), `missing ${name[1]}`);
  }
});

test("session start doesn't run on resume", () => {
  const group = hooksConfig.hooks.SessionStart.find((g) =>
    g.hooks[0].command.includes("/session-start.js"),
  );
  assert.strictEqual(group.matcher, "startup|clear|compact");
});

// ===========================================================================

(async () => {
  for (const t of tests) {
    if (t.title) {
      console.log(`\n# ${t.title}`);
      continue;
    }
    try {
      await t.fn();
      passed++;
      console.log(`  ok   ${t.name}`);
    } catch (err) {
      failures.push(t.name);
      console.log(`FAIL   ${t.name}: ${err.message}`);
    }
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
