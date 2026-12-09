import type { ShellKind } from "@workspace/sandbox";

const SAFE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const DANGEROUS_ENV_NAMES = new Set([
  "PATH",
  "IFS",
  "ENV",
  "BASH_ENV",
  "CDPATH",
  "GLOBIGNORE",
  "FPATH",
  "ZDOTDIR",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "PERL5OPT",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
  "GIT_EXTERNAL_DIFF",
  "GIT_PAGER",
  "GIT_EDITOR",
  "EDITOR",
  "VISUAL",
]);

const DANGEROUS_ENV_PREFIXES = ["LD_", "DYLD_", "BASH_FUNC_"];

const CONTROL_FLOW_WORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "select",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "in",
  "function",
  "time",
  "coproc",
  "!",
]);

const FORBIDDEN_COMMANDS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "pwsh",
  "powershell",
  "powershell.exe",
  "cmd",
  "cmd.exe",
  "eval",
  "exec",
  "source",
  ".",
  "sudo",
  "su",
  "doas",
  "env",
  "xargs",
  "nohup",
  "timeout",
  "ssh",
  "scp",
  "sftp",
  "iex",
  "invoke-expression",
]);

const INLINE_EVAL_FLAGS: Readonly<Record<string, readonly string[]>> = {
  node: ["-e", "--eval", "-p", "--print"],
  python: ["-c"],
  python3: ["-c"],
  ruby: ["-e"],
  perl: ["-e", "-E"],
  php: ["-r"],
};

const DANGEROUS_TOOL_FLAGS: Readonly<Record<string, readonly string[]>> = {
  git: ["-c", "--config-env", "--git-dir", "--work-tree", "--exec-path"],
  find: ["-exec", "-execdir", "-ok", "-okdir", "-delete"],
  sed: ["-i", "--in-place"],
  curl: [
    "-o",
    "--output",
    "-O",
    "--remote-name",
    "-d",
    "--data",
    "--data-raw",
    "--data-binary",
    "-F",
    "--form",
    "-T",
    "--upload-file",
  ],
};

const SUBCOMMAND_CLIS = new Set([
  "git",
  "pnpm",
  "npm",
  "yarn",
  "bun",
  "vp",
  "cargo",
  "docker",
  "podman",
  "kubectl",
  "helm",
  "gh",
  "uv",
  "pip",
  "poetry",
  "go",
  "rustup",
  "brew",
  "apt",
  "apt-get",
  "systemctl",
]);

const RUN_FORWARDER_CLIS = new Set(["pnpm", "npm", "yarn", "bun", "vp"]);

type LexToken =
  | { kind: "word"; value: string; wasQuoted: boolean }
  | { kind: "sep"; value: string }
  | { kind: "safe-redirect" };

function isDangerousEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  if (DANGEROUS_ENV_NAMES.has(upper)) {
    return true;
  }
  return DANGEROUS_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

function isSimpleWordChar(ch: string): boolean {
  return !/[\s;|&<>()`$"'\\#{}]/u.test(ch);
}

function isSafeRedirectAt(
  command: string,
  index: number
): { nextIndex: number } | null {
  const rest = command.slice(index);
  const match =
    /^(?:2>&1|1>&2|(?:1|2)?>\s*\/dev\/null)(?=$|\s|;|&&|\|\||\||#)/u.exec(rest);
  if (!match) {
    return null;
  }
  return { nextIndex: index + match[0].length };
}

function tokenizeSafeBash(command: string): LexToken[] | null {
  const tokens: LexToken[] = [];
  let i = 0;

  while (i < command.length) {
    const ch = command[i]!;

    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      tokens.push({ kind: "sep", value: "\n" });
      i += 1;
      continue;
    }

    if (ch === ";") {
      tokens.push({ kind: "sep", value: ";" });
      i += 1;
      continue;
    }

    if (ch === "&") {
      if (command[i + 1] === "&") {
        tokens.push({ kind: "sep", value: "&&" });
        i += 2;
        continue;
      }
      return null;
    }

    if (ch === "|") {
      if (command[i + 1] === "|") {
        tokens.push({ kind: "sep", value: "||" });
        i += 2;
        continue;
      }
      tokens.push({ kind: "sep", value: "|" });
      i += 1;
      continue;
    }

    const safeRedir = isSafeRedirectAt(command, i);
    if (safeRedir) {
      tokens.push({ kind: "safe-redirect" });
      i = safeRedir.nextIndex;
      continue;
    }

    // Check `2>` or `>` before treating digits as part of a word.
    if (ch === ">" || ch === "<") {
      return null;
    }

    // Fail closed on any comment, substitution, subshell, brace group, or expansion outside single quotes.
    if (
      ch === "#" ||
      ch === "$" ||
      ch === "`" ||
      ch === "(" ||
      ch === ")" ||
      ch === "{" ||
      ch === "}"
    ) {
      return null;
    }

    let word = "";
    let wasQuoted = false;
    let hasPart = false;

    while (i < command.length) {
      const cur = command[i]!;

      if (
        cur === " " ||
        cur === "\t" ||
        cur === "\r" ||
        cur === "\n" ||
        cur === ";" ||
        cur === "|" ||
        cur === "&"
      ) {
        break;
      }

      if (cur === ">" || cur === "<") {
        if (hasPart && /^\d+$/u.test(word) && cur === ">") {
          const fdRedir = isSafeRedirectAt(command, i - word.length);
          if (fdRedir) {
            word = "";
            hasPart = false;
            tokens.push({ kind: "safe-redirect" });
            i = fdRedir.nextIndex;
            break;
          }
        }
        return null;
      }

      if (
        cur === "#" ||
        cur === "$" ||
        cur === "`" ||
        cur === "(" ||
        cur === ")" ||
        cur === "{" ||
        cur === "}"
      ) {
        return null;
      }

      if (cur === "'") {
        wasQuoted = true;
        hasPart = true;
        i += 1;
        let closed = false;
        while (i < command.length) {
          if (command[i] === "'") {
            closed = true;
            i += 1;
            break;
          }
          word += command[i]!;
          i += 1;
        }
        if (!closed) {
          return null;
        }
        continue;
      }

      if (cur === '"') {
        wasQuoted = true;
        hasPart = true;
        i += 1;
        let closed = false;
        while (i < command.length) {
          const inner = command[i]!;
          if (inner === '"') {
            closed = true;
            i += 1;
            break;
          }
          // Reject expansion inside double quotes.
          if (inner === "$" || inner === "`") {
            return null;
          }
          if (inner === "\\") {
            if (i + 1 >= command.length) {
              return null;
            }
            const escaped = command[i + 1]!;
            if (
              escaped === '"' ||
              escaped === "\\" ||
              escaped === "$" ||
              escaped === "`"
            ) {
              word += escaped;
              i += 2;
              continue;
            }
            if (escaped === "\n") {
              i += 2;
              continue;
            }
            word += "\\" + escaped;
            i += 2;
            continue;
          }
          word += inner;
          i += 1;
        }
        if (!closed) {
          return null;
        }
        continue;
      }

      if (cur === "\\") {
        if (i + 1 >= command.length) {
          return null;
        }
        const next = command[i + 1]!;
        hasPart = true;
        if (next === "\n") {
          i += 2;
          continue;
        }
        word += next;
        i += 2;
        continue;
      }

      if (!isSimpleWordChar(cur)) {
        return null;
      }

      hasPart = true;
      word += cur;
      i += 1;
    }

    if (hasPart) {
      tokens.push({ kind: "word", value: word, wasQuoted });
    }
  }

  return tokens;
}

function validateSimpleCommand(
  segment: { value: string; wasQuoted: boolean }[]
): string[] | null {
  if (segment.length === 0) {
    return null;
  }

  // Strip leading safe KEY=val env assignments.
  let idx = 0;
  while (idx < segment.length) {
    const tok = segment[idx]!;
    if (tok.wasQuoted) {
      break;
    }
    const eqIndex = tok.value.indexOf("=");
    if (eqIndex <= 0) {
      break;
    }
    const envName = tok.value.slice(0, eqIndex);
    if (!SAFE_ENV_NAME.test(envName)) {
      break;
    }
    if (isDangerousEnvName(envName)) {
      return null;
    }
    idx += 1;
  }

  const args = segment.slice(idx).map((t) => t.value);
  if (args.length === 0) {
    return null;
  }

  const first = args[0]!;
  const lowerFirst = first.toLowerCase();
  const baseCommand = lowerFirst.split("/").at(-1) ?? lowerFirst;

  if (CONTROL_FLOW_WORDS.has(lowerFirst)) {
    return null;
  }

  if (FORBIDDEN_COMMANDS.has(baseCommand)) {
    return null;
  }

  const inlineFlags = INLINE_EVAL_FLAGS[baseCommand];
  if (inlineFlags) {
    for (const arg of args.slice(1)) {
      if (inlineFlags.includes(arg)) {
        return null;
      }
    }
  }

  const dangerousFlags = DANGEROUS_TOOL_FLAGS[baseCommand];
  if (dangerousFlags) {
    for (const arg of args.slice(1)) {
      for (const flag of dangerousFlags) {
        if (arg === flag || arg.startsWith(`${flag}=`)) {
          return null;
        }
      }
    }
  }

  return args;
}

function parseSafePowerShell(command: string): string[][] | null {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // Reject any PowerShell chaining, subexpressions, redirects, variables, or comments.
  if (/[;|&<>()`$#{}]/u.test(trimmed)) {
    return null;
  }
  if (/[\r\n]/u.test(trimmed)) {
    return null;
  }

  const tokens: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let val = "";
      let closed = false;
      while (i < trimmed.length) {
        if (trimmed[i] === quote) {
          closed = true;
          i += 1;
          break;
        }
        val += trimmed[i]!;
        i += 1;
      }
      if (!closed) {
        return null;
      }
      tokens.push(val);
      continue;
    }
    let word = "";
    while (i < trimmed.length && trimmed[i] !== " " && trimmed[i] !== "\t") {
      word += trimmed[i]!;
      i += 1;
    }
    tokens.push(word);
  }

  if (tokens.length === 0) {
    return null;
  }
  const base = (tokens[0]!.split(/[\\/]/u).at(-1) ?? tokens[0]!).toLowerCase();
  if (FORBIDDEN_COMMANDS.has(base)) {
    return null;
  }
  return [tokens];
}

/**
 * Parse a shell command into validated simple-command token arrays.
 *
 * Fails closed (`null`) on any unapproved metacharacter, expansion,
 * file redirection, dangerous env override, wrapper binary, or dangerous flag.
 */
export function parseShellCommand(
  command: string,
  shell: ShellKind = "bash"
): string[][] | null {
  if (shell === "powershell") {
    return parseSafePowerShell(command);
  }

  const lexed = tokenizeSafeBash(command);
  if (!lexed) {
    return null;
  }

  const commands: string[][] = [];
  let current: { value: string; wasQuoted: boolean }[] = [];

  for (const token of lexed) {
    if (token.kind === "safe-redirect") {
      continue;
    }
    if (token.kind === "sep") {
      if (current.length === 0) {
        // Allow consecutive newlines after a completed segment, reject empty `&&` / `;`.
        if (token.value === "\n") {
          continue;
        }
        return null;
      }
      const validated = validateSimpleCommand(current);
      if (!validated) {
        return null;
      }
      commands.push(validated);
      current = [];
      continue;
    }
    current.push({ value: token.value, wasQuoted: token.wasQuoted });
  }

  if (current.length > 0) {
    const validated = validateSimpleCommand(current);
    if (!validated) {
      return null;
    }
    commands.push(validated);
  }

  return commands.length > 0 ? commands : null;
}

/** Check whether every simple subcommand matches the token prefix rule. */
export function matchesCommandAllowRule(
  ruleTokens: readonly string[],
  command: string,
  shell: ShellKind = "bash"
): boolean {
  if (ruleTokens.length === 0) {
    return false;
  }
  const parsed = parseShellCommand(command, shell);
  if (!parsed) {
    return false;
  }
  return parsed.every((subcommand) => {
    if (subcommand.length < ruleTokens.length) {
      return false;
    }
    return ruleTokens.every((tok, idx) => subcommand[idx] === tok);
  });
}

/**
 * Suggest a minimal safe token prefix for a single simple command.
 *
 * Returns `undefined` for compound, unparseable, or dangerous commands so the
 * approval UI omits "always allow" for them.
 */
export function suggestShellAllowRule(
  command: string,
  shell: ShellKind = "bash"
): string[] | undefined {
  const parsed = parseShellCommand(command, shell);
  if (!parsed || parsed.length !== 1) {
    return undefined;
  }
  const tokens = parsed[0]!;
  if (tokens.length === 0) {
    return undefined;
  }

  const head = (tokens[0]!.split("/").at(-1) ?? tokens[0]!).toLowerCase();

  if (
    RUN_FORWARDER_CLIS.has(head) &&
    tokens[1] === "run" &&
    tokens[2] &&
    !tokens[2].startsWith("-")
  ) {
    return tokens.slice(0, 3);
  }

  if (SUBCOMMAND_CLIS.has(head) && tokens[1] && !tokens[1].startsWith("-")) {
    return tokens.slice(0, 2);
  }

  return tokens.slice(0, 1);
}
