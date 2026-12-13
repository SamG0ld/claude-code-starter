#!/usr/bin/env node
/**
 * Block Credential Output - PreToolUse hook for Bash and PowerShell
 *
 * Cross-platform (Windows, macOS, Linux)
 *
 * Stops commands that print credentials into the conversation: git remote URLs,
 * git config dumps, environment dumps, .env files, and URLs with a login in
 * them. GitHub revokes tokens that leak, which has broken deployments.
 *
 * Why a hook and not deny rules: deny rules miss `bash -c`, commands called by
 * full path and `git -C`, need separate rules for PowerShell, and can't offer an
 * override.
 *
 * It looks at the command being run, not at text that mentions one, so searching
 * for "git remote -v" or writing it in a commit message is fine.
 *
 * Override: a trailing `# allow-cred` comment (`<# allow-cred #>` also works in
 * PowerShell) turns the block into a permission prompt for the user, and logs
 * it to ~/.claude/logs/hook-bypass.log. The log says what kind of secret, where
 * and in which session, but not the command itself: no masking reliably keeps a
 * password out of free text. The block message doesn't mention the override on
 * purpose: it is the user's to offer.
 *
 * This catches accidents. It is not a wall against someone determined: a script
 * file, `python -c`, or a variable holding the command all get past it. So does
 * searching a .env file for a name that doesn't look secret. If the hook itself fails, the command is
 * allowed.
 */

const fs = require("fs");
const path = require("path");
const { getClaudeDir, readStdinJson, output, log } = require("../lib/utils");

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const FILE_PRINTERS = new Set(
  "cat less more head tail bat nl tac sort strings type gc get-content".split(" "),
);
const LISTERS = new Set(["get-childitem", "gci", "dir", "ls", "get-item", "gi"]);
const SEARCHERS = new Set(["grep", "egrep", "fgrep", "rg", "findstr"]);
const KEYWORDS = new Set("if then elif else while until do ! { time".split(" "));

// Commands that run another command: which of their options take a value, and
// how many plain arguments come before the inner command.
const WRAPPERS = {
  sudo: { values: ["-u", "--user", "-g", "--group", "-h", "-p", "-C", "-r", "-t"], skip: 0 },
  env: { values: ["-u", "--unset", "-C", "--chdir"], skip: 0 },
  xargs: { values: ["-I", "-n", "-P", "-L", "-d", "-s", "-a", "-E"], skip: 0 },
  timeout: { values: ["-s", "-k"], skip: 1 },
  nohup: { values: [], skip: 0 },
  nice: { values: ["-n"], skip: 0 },
  command: { values: [], skip: 0 },
  exec: { values: ["-a"], skip: 0 },
  ssh: {
    values: "-b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w".split(" "),
    skip: 1,
  },
};
const CONTAINER_EXEC = {
  values: "-e --env --env-file -u --user -w --workdir -n --namespace -c --container --index".split(" "),
  skip: 1,
};

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const NAMED_VALUE = /^\$[\w:.]+$/;
// `echo $API_TOKEN`, but not `echo $key` in a loop.
const SECRET_VARIABLE =
  /\$\{?(?:env:)?\w*(?:TOKEN|SECRET|PASSW|CREDENTIAL|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)\w*(?![\w:])/;
const SECRET_NAME = /secret|token|passw|credential|key/i;

/**
 * Take heredoc bodies and PowerShell here-strings out of the text before it is
 * parsed. They are data: a quote or bracket in one must not affect the rest.
 * Each heredoc leaves a \u0001<index>\u0001 mark, so a body fed to a shell can
 * still be checked.
 */
function extractHeredocs(text, shell) {
  const bodies = [];
  if (shell === "PowerShell") {
    return { text: text.replace(/@(['"])[ \t]*\r?\n[\s\S]*?\n\1@/g, "''"), bodies };
  }
  const opener = /(?<!<)<<(-?)[ \t]*(?:\\|(['"]))?([A-Za-z_][\w.-]*)\2/g;
  let out = text;
  for (let match; (match = opener.exec(out)); ) {
    const lineEnd = out.indexOf("\n", opener.lastIndex);
    if (lineEnd === -1) break;
    const tag = match[3].replace(/\W/g, "\\$&");
    const indent = match[1] ? "\\t*" : "";
    const close = out
      .slice(lineEnd)
      .match(new RegExp(`\\n${indent}${tag}[ \\t]*\\r?(?=\\n|\\)|$)`));
    if (!close) continue;
    const mark = `\u0001${bodies.length}\u0001`;
    bodies.push(out.slice(lineEnd + 1, lineEnd + close.index));
    out =
      out.slice(0, match.index) +
      mark +
      out.slice(opener.lastIndex, lineEnd) +
      out.slice(lineEnd + close.index + close[0].length);
    opener.lastIndex = match.index + mark.length;
  }
  return { text: out, bodies };
}

/**
 * Split a command line into simple commands.
 * Returns { segments, nested, trailingComment }, where each segment is
 * { words, piped, heredoc, silent } and nested holds the text of $(...) and `...`.
 */
function parse(text, shell) {
  const isPowerShell = shell === "PowerShell";
  const escape = isPowerShell ? "`" : "\\";
  const segments = [];
  const nested = [];
  let words = [];
  let heredoc = null; // index of the body fed to this command
  let silent = false; // output goes to a file, not the conversation
  let word = null; // null means no word has started
  let redirect = null; // "in" or "out": what the next word is for
  let trailingComment = null;

  const endWord = () => {
    if (word === null) return;
    // `cat < .env` prints the file, so input files count as arguments.
    if (redirect === "out") silent ||= !/^(\d|-|\/dev\/(stdout|stderr|tty|fd\/.*))$/.test(word);
    else if (redirect !== "err") words.push(word);
    redirect = null;
    word = null;
  };
  const endSegment = (piped) => {
    endWord();
    redirect = null;
    if (words.length) segments.push({ words, piped, heredoc, silent });
    words = [];
    heredoc = null;
    silent = false;
  };
  const add = (chars) => {
    word = (word === null ? "" : word) + chars;
    trailingComment = null;
  };

  /** Read $(...) starting at the "(", and return the index of its ")". */
  const substitution = (open) => {
    let depth = 0;
    let quote = null;
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === escape && quote === '"') i++;
        else if (c === quote) quote = null;
      } else if (c === escape) i++;
      else if (c === "'" || c === '"') quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        nested.push(text.slice(open + 1, i));
        return i;
      }
    }
    nested.push(text.slice(open + 1));
    return text.length;
  };
  const backticks = (open) => {
    const close = text.indexOf("`", open + 1);
    const end = close === -1 ? text.length : close;
    nested.push(text.slice(open + 1, end));
    return end;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];

    if (c === escape) {
      if (next === "\n") i++;
      else if (next !== undefined) add(text[++i]);
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      const end = close === -1 ? text.length : close;
      add(text.slice(i + 1, end));
      i = end;
    } else if (c === '"') {
      add("");
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === escape && i + 1 < text.length) add(text[++i]);
        else if (text[i] === "$" && text[i + 1] === "(") {
          i = substitution(i + 1);
          add("$()");
        } else if (text[i] === "`" && !isPowerShell) {
          i = backticks(i);
          add("$()");
        } else add(text[i]);
      }
    } else if (c === "$" && next === "(") {
      i = substitution(i + 1);
      add("$()");
    } else if (c === "`" && !isPowerShell) {
      i = backticks(i);
      add("$()");
    } else if (isPowerShell && c === "<" && next === "#") {
      const close = text.indexOf("#>", i + 2);
      const end = close === -1 ? text.length : close;
      endWord();
      trailingComment = text.slice(i + 2, end);
      i = end + 1;
    } else if (c === "#" && word === null) {
      const eol = text.indexOf("\n", i);
      const end = eol === -1 ? text.length : eol;
      trailingComment = text.slice(i + 1, end);
      i = end - 1;
    } else if (c === "\u0001") {
      const end = text.indexOf("\u0001", i + 1);
      endWord();
      heredoc = Number(text.slice(i + 1, end));
      i = end;
    } else if (c === ">" || c === "<") {
      // A bare number before a redirect is a file descriptor, not a word.
      const descriptor = word !== null && /^\d+$/.test(word) ? word : null;
      if (descriptor) word = null;
      endWord();
      while (/[<>&|]/.test(text[i + 1] || "")) i++;
      if (c === "<") redirect = "in";
      else redirect = descriptor === null || descriptor === "1" ? "out" : "err";
      trailingComment = null;
    } else if (c === "&" && next === ">") {
      endWord();
    } else if (c === "\n") {
      endSegment(false);
    } else if (c === "|" && next !== "|") {
      endSegment(true);
      if (next === "&") i++;
      trailingComment = null;
    } else if (c === "(" && !isPowerShell && /^\w+\+?=$/.test(word || "")) {
      // An array: its items are data. ":" is the shell's do-nothing command.
      word = null;
      words.push(":");
    } else if (/[;&|()]/.test(c) || (isPowerShell && /[{}]/.test(c))) {
      endSegment(false);
      trailingComment = null;
    } else if (/\s/.test(c)) {
      endWord();
    } else add(c);
  }
  endSegment(false);
  return { segments, nested, trailingComment };
}

const commandName = (word) =>
  word.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");

/** Drop a wrapper's own options and arguments, leaving the inner command. */
function unwrap(args, { values, skip }) {
  let left = skip;
  let i = 0;
  for (; i < args.length; i++) {
    if (args[i] === "--") continue;
    if (args[i].startsWith("-")) {
      if (values.includes(args[i])) i++;
    } else if (!ASSIGNMENT.test(args[i]) && left-- <= 0) break;
  }
  return args.slice(i);
}

function isEnvFile(word) {
  const base = word.split(/[\\/]/).pop();
  return (
    /^[\w-]*\.env([.*].*)?$/i.test(base) &&
    !/\.(example|sample|template|tpl|dist|schema|ts|js|mjs|py|md)$/i.test(base)
  );
}

/** Would sed, awk or grep print a whole .env file, or the secrets in it? */
function filterPrintsFile(name, args) {
  const all = args.join(" ");
  if (name === "sed") {
    return !args.some((a) => /^(-i|--in-place)/.test(a)) && !all.includes("=.*");
  }
  if (name === "awk") return !/\$1\b/.test(all) || /\$(0|[2-9]|NF)|print\s*[};]/.test(all);
  const flags = args.filter((a) => /^-/.test(a));
  if (flags.some((f) => /^(-[a-z]*[cqlLo][a-z]*|--(count|quiet|silent|files|only)\b.*)$/i.test(f))) {
    return false;
  }
  const pattern = args.find((a) => !a.startsWith("-"));
  return flags.some((f) => /^(-[a-z]*v[a-z]*|--invert-match)$/.test(f)) || /^[.^=*$]*$/.test(pattern) || SECRET_NAME.test(pattern);
}

/**
 * Does the next command in the pipe hide the values? `allowFilter` accepts
 * filtering out secret-looking names, which is enough for an environment dump.
 */
function hidesValues(words, allowFilter) {
  if (!words) return false;
  const name = commandName(words[0]);
  const args = words.slice(1);
  const all = args.join(" ");
  if (name === "wc") return true;
  if (name === "cut") return /-d ?=/.test(all) && /-f ?1\b(?![,-])/.test(all);
  if (name === "select" || name === "select-object") {
    return /\bname\b/i.test(all) && !/value|\*/i.test(all);
  }
  return (
    allowFilter &&
    SEARCHERS.has(name) &&
    args.some((a) => /^(-[a-z]*v[a-z]*|--invert-match|\/v)$/i.test(a)) &&
    SECRET_NAME.test(all)
  );
}

function checkGit(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    i += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  const plain = rest.filter((a) => !a.startsWith("-"));

  if (sub === "remote") {
    const prints =
      rest.some((a) => /^(-v+|--verbose)$/.test(a)) ||
      plain[0] === "get-url" ||
      (plain[0] === "show" && plain.length > 1);
    return prints ? "git remote URLs" : null;
  }
  if (sub === "ls-remote" && rest.includes("--get-url")) return "git remote URLs";
  if (sub === "config") {
    if (
      rest.some((a) => ["-l", "--list", "--get-urlmatch"].includes(a)) ||
      plain[0] === "list" ||
      (rest.includes("--get-regexp") && !/^\^?(alias|user|core|branch|color|pull|push)\b/.test(plain[0] || ""))
    ) {
      return "git configuration";
    }
    if (rest.some((a) => /^--(unset|add|replace-all)/.test(a))) return null;
    const key = plain.findIndex((a) => /^remote\..+url$/i.test(a));
    const reads =
      rest.some((a) => a.startsWith("--get")) ||
      plain[0] === "get" ||
      key === plain.length - 1;
    return key !== -1 && reads ? "git remote URLs" : null;
  }
  return null;
}

/**
 * Is this argument a URL with a login in it? Only the start counts, so text that
 * mentions such a URL is left alone.
 */
function hasLogin(word) {
  const match = word.match(/^(?:[\w-]+=)?([a-z][\w+.-]*):\/\/([^\s/@]*)@([^\s/:?]*)/i);
  if (!match) return false;
  const [, scheme, login, host] = match;
  // Variables, placeholders and search patterns: no real password there.
  if (/[$<>*[\]{}()]/.test(login)) return false;
  const web = /^https?$/i.test(scheme);
  // Local development databases use throwaway passwords.
  if (/^(localhost|127\.|host\.docker\.internal)/.test(host)) return false;
  if (!web && !host.includes(".")) return false;
  const at = login.indexOf(":");
  if (at !== -1) return at < login.length - 1;
  return web && (/^(gh[a-z]_|github_pat_|glpat-)/.test(login) || /^[\w-]{20,}$/.test(login));
}

/**
 * What one simple command would expose, or null.
 * context: { shell, next, heredoc, bodies }, where next is the command its
 * output is piped into.
 */
function checkCommand(words, context) {
  const { shell, next, heredoc, bodies } = context;
  let start = 0;
  if (shell === "PowerShell") {
    // `$x = command` and `$x=command`
    if (NAMED_VALUE.test(words[0]) && /^[+]?=$/.test(words[1] || "")) start = 2;
    else if (/^\$[\w:.]+=./.test(words[0])) {
      words = [words[0].replace(/^\$[\w:.]+=/, ""), ...words.slice(1)];
    }
  }
  while (
    start < words.length &&
    (KEYWORDS.has(words[start]) || ASSIGNMENT.test(words[start]))
  ) {
    start++;
  }
  const name = start < words.length ? commandName(words[start]) : "";
  const args = words.slice(start + 1);

  const quotesText =
    SEARCHERS.has(name) ||
    (name === "git" && args.some((a) => a === "commit" || a === "grep"));
  if (!quotesText && words.some(hasLogin)) return "a URL with a login in it";
  if (!name) return null;

  const run = (text, innerShell) => scan(text, { ...context, shell: innerShell });
  const body = heredoc === null ? "" : bodies[heredoc] || "";

  if (name === "git") return checkGit(args);

  if (SHELLS.has(name)) {
    const flag = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    return run(flag === -1 ? body : args[flag + 1] || "", "Bash");
  }
  if (["eval", "iex", "invoke-expression"].includes(name)) return run(args.join(" "), shell);
  if (POWERSHELLS.has(name)) {
    const flag = args.findIndex((a) => /^-c(o|om|omm|omma|omman|ommand)?$/i.test(a));
    return flag !== -1 ? run(args.slice(flag + 1).join(" "), "PowerShell") : null;
  }
  if (name === "cmd") {
    const flag = args.findIndex((a) => /^\/[ck]$/i.test(a));
    return flag !== -1 ? run(args.slice(flag + 1).join(" "), "PowerShell") : null;
  }

  const environment = () => (hidesValues(next, true) ? null : "environment variables");
  if (name === "printenv") {
    const names = args.filter((a) => !a.startsWith("-"));
    if (!names.length) return environment();
    return names.some((n) => SECRET_NAME.test(n)) ? "a secret environment variable" : null;
  }
  if (["echo", "printf", "write-output", "write-host"].includes(name)) {
    // Piped is fine: `echo $TOKEN | docker login --password-stdin` prints nothing.
    return !next && args.some((a) => SECRET_VARIABLE.test(a)) ? "a secret environment variable" : null;
  }
  if (name === "set") return args.length ? null : environment();
  if (["export", "declare", "typeset"].includes(name)) {
    return args.every((a) => /^-[xp]+$/.test(a)) ? environment() : null;
  }

  if (Object.hasOwn(WRAPPERS, name)) {
    if (name === "command" && /^-[vV]/.test(args[0] || "")) return null;
    const inner = unwrap(args, WRAPPERS[name]);
    if (name === "env" && !inner.length) return environment();
    // ssh joins its arguments and hands them to a shell on the other side.
    if (name === "ssh") return run(inner.length ? inner.join(" ") : body, "Bash");
    return inner.length ? checkCommand(inner, context) : null;
  }
  if (["docker", "podman", "kubectl", "docker-compose"].includes(name)) {
    const inContainer = { ...context, shell: "Bash" };
    const exec = args.indexOf("exec");
    if (exec !== -1) {
      const inner = unwrap(args.slice(exec + 1), CONTAINER_EXEC);
      return inner.length ? checkCommand(inner, inContainer) : null;
    }
    // `run` has too many options to list, so look for the command by name.
    const at = args.findIndex(
      (a, i) =>
        i > args.indexOf("run") + 1 &&
        /^(env|printenv|cat|sh|bash)$/.test(a) &&
        !args[i - 1].startsWith("-"),
    );
    return args.includes("run") && at !== -1 ? checkCommand(args.slice(at), inContainer) : null;
  }
  if (name === "find") {
    const exec = args.findIndex((a) => /^-(exec|execdir|ok)$/.test(a));
    if (exec === -1 || !args.some(isEnvFile)) return null;
    const inner = args.slice(exec + 1).map((a) => (a === "{}" ? ".env" : a));
    return inner.length ? checkCommand(inner, context) : null;
  }

  if (LISTERS.has(name) && args.some((a) => /^env:[\\/*]*$/i.test(a))) return environment();
  if (FILE_PRINTERS.has(name) && args.some((a) => /(^|[\\/])\.git[\\/]config$/.test(a))) {
    return "git remote URLs";
  }
  if (args.some(isEnvFile) && !hidesValues(next, false)) {
    const filter = ["sed", "awk", "grep", "egrep", "fgrep", "rg"].includes(name);
    if (filter ? filterPrintsFile(name, args) : FILE_PRINTERS.has(name)) return "a .env file";
  }
  return null;
}

function scan(text, context) {
  const { segments, nested } = parse(text, context.shell);
  for (let i = 0; i < segments.length; i++) {
    const { words, piped, heredoc, silent } = segments[i];
    if (silent) continue;
    const following = segments[i + 1];
    // The last command's output goes wherever the surrounding command's does.
    let next = following ? null : context.next;
    if (piped && following) next = following.words;
    const found = checkCommand(words, {
      ...context,
      next,
      heredoc: heredoc ?? (following ? null : context.heredoc),
    });
    if (found) return found;
  }
  for (const inner of nested) {
    const found = scan(inner, { ...context, next: null, heredoc: null });
    if (found) return found;
  }
  return null;
}

/** What a command line would expose ("git remote URLs", ...), or null. */
function findExposure(command, shell = "Bash") {
  const { text, bodies } = extractHeredocs(command, shell);
  return scan(text, { shell, next: null, heredoc: null, bodies });
}

const hasOverride = (command, shell) =>
  /^\s*allow-cred\s*$/.test(
    parse(extractHeredocs(command, shell).text, shell).trailingComment || "",
  );

function logOverride(exposure, input) {
  try {
    const dir = path.join(getClaudeDir(), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const entry = [
      new Date().toISOString(),
      "block-credential-output ASK",
      `exposes=${JSON.stringify(exposure)}`,
      `tool=${input.tool_name}`,
      `cwd=${JSON.stringify(input.cwd || "")}`,
      `session=${input.session_id || ""}`,
    ].join(" ");
    fs.appendFileSync(path.join(dir, "hook-bypass.log"), `${entry}\n`, { mode: 0o600 });
  } catch (err) {
    log(`[CredentialHook] could not write the log: ${err.message}`);
  }
}

async function main() {
  const input = await readStdinJson();
  const toolInput = input.tool_input || {};
  const shell = input.tool_name === "PowerShell" ? "PowerShell" : "Bash";
  if (typeof toolInput.command !== "string") return;

  const exposure = findExposure(toolInput.command, shell);
  if (!exposure) return;

  const override = hasOverride(toolInput.command, shell);
  if (override) logOverride(exposure, input);
  output({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: override ? "ask" : "deny",
      permissionDecisionReason: override
        ? `This prints ${exposure} into the conversation. Allow it?`
        : `BLOCKED: this would print ${exposure} into the conversation, and leaked tokens get revoked. ` +
          "If you need it to fix a problem, tell the user what's wrong and give them the command to run themselves.",
    },
  });
}

if (require.main === module) {
  main()
    .catch((err) => log(`[CredentialHook] Error: ${err.message}`))
    // Exit only once stdout is flushed; pipes are asynchronous on Windows.
    .finally(() => process.stdout.write("", () => process.exit(0)));
}

module.exports = { findExposure };
