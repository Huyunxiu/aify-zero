import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFakeSandbox } from "@workspace/sandbox";
import { afterEach, describe, expect, test } from "vitest";

import {
  isWorkspaceSafeEditPath,
  matchesAllowRule,
  matchesAnyAllowRule,
  suggestAllowRule,
} from "../../src/approval/allow-rules.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aify-allow-rules-"));
  tempDirs.push(dir);
  return dir;
}

async function cleanupTempDirs(): Promise<void> {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
}

describe(isWorkspaceSafeEditPath, () => {
  afterEach(cleanupTempDirs);
  test("allows existing and nested non-existent files inside projectDirs", async () => {
    const root = await makeTempDir();
    const project = join(root, "repo");
    await mkdir(join(project, "src"), { recursive: true });
    const sandbox = createFakeSandbox({ cwd: project });

    await expect(
      isWorkspaceSafeEditPath("src/index.ts", [project], sandbox)
    ).resolves.toBeTruthy();
    await expect(
      isWorkspaceSafeEditPath("new-dir/nested/file.ts", [project], sandbox)
    ).resolves.toBeTruthy();
  });

  test("rejects outside-workspace paths and external sibling worktrees", async () => {
    const root = await makeTempDir();
    const project = join(root, "repo-feat");
    const mainRepo = join(root, "repo");
    const siblingWorktree = join(root, "repo-feat-2");
    await mkdir(project, { recursive: true });
    await mkdir(mainRepo, { recursive: true });
    await mkdir(siblingWorktree, { recursive: true });
    const sandbox = createFakeSandbox({ cwd: project });

    await expect(
      isWorkspaceSafeEditPath(join(mainRepo, "src/a.ts"), [project], sandbox)
    ).resolves.toBeFalsy();
    await expect(
      isWorkspaceSafeEditPath(
        join(siblingWorktree, "src/a.ts"),
        [project],
        sandbox
      )
    ).resolves.toBeFalsy();
    await expect(
      isWorkspaceSafeEditPath("../repo/src/a.ts", [project], sandbox)
    ).resolves.toBeFalsy();
  });

  test("rejects .git directories, .git hooks, and linked worktree .git pointer files", async () => {
    const root = await makeTempDir();
    const project = join(root, "repo");
    await mkdir(join(project, ".git", "hooks"), { recursive: true });
    const sandbox = createFakeSandbox({ cwd: project });

    await expect(
      isWorkspaceSafeEditPath(".git/hooks/pre-commit", [project], sandbox)
    ).resolves.toBeFalsy();
    await expect(
      isWorkspaceSafeEditPath(".git", [project], sandbox)
    ).resolves.toBeFalsy();
    await expect(
      isWorkspaceSafeEditPath("./sub/../.git/config", [project], sandbox)
    ).resolves.toBeFalsy();
  });

  test("rejects symlinks inside workspace that point outside projectDirs", async () => {
    const root = await makeTempDir();
    const project = join(root, "repo");
    const outside = join(root, "outside");
    await mkdir(project, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(project, "escape"));
    const sandbox = createFakeSandbox({ cwd: project });

    await expect(
      isWorkspaceSafeEditPath("escape/secret.txt", [project], sandbox)
    ).resolves.toBeFalsy();
  });
});

describe(matchesAllowRule, () => {
  afterEach(cleanupTempDirs);

  test("matches an exact command only in its own directory", async () => {
    const root = await makeTempDir();
    const repo = join(root, "repo");
    const other = join(root, "other");
    await mkdir(repo, { recursive: true });
    await mkdir(other, { recursive: true });
    const sandbox = createFakeSandbox({ cwd: repo });
    const rule = {
      kind: "command" as const,
      tool: "bash" as const,
      command: "rg -n foo",
      cwd: repo,
    };

    await expect(
      matchesAllowRule(
        rule,
        { toolName: "bash", input: { command: "rg -n foo" } },
        sandbox
      )
    ).resolves.toBeTruthy();

    // A different argument or working directory is a different permission.
    await expect(
      matchesAllowRule(
        rule,
        { toolName: "bash", input: { command: 'rg --pre "sh -c id" foo' } },
        sandbox
      )
    ).resolves.toBeFalsy();
    await expect(
      matchesAllowRule(
        rule,
        {
          toolName: "bash",
          input: { command: "rg -n foo", workdir: other },
        },
        sandbox
      )
    ).resolves.toBeFalsy();

    // A command has one canonical text, so padding never changes the match.
    await expect(
      matchesAllowRule(
        rule,
        { toolName: "bash", input: { command: "  rg -n foo  " } },
        sandbox
      )
    ).resolves.toBeTruthy();

    // A compound command is one string and matches only itself.
    await expect(
      matchesAllowRule(
        rule,
        { toolName: "bash", input: { command: "rg -n foo && rm -rf /" } },
        sandbox
      )
    ).resolves.toBeFalsy();
  });

  test("trusts all shell through a tool rule", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });

    await expect(
      matchesAllowRule(
        { kind: "tool", toolName: "bash" },
        { toolName: "bash", input: { command: 'rg --pre "sh -c id" foo' } },
        sandbox
      )
    ).resolves.toBeTruthy();
    await expect(
      matchesAllowRule(
        { kind: "tool", toolName: "bash" },
        { toolName: "powershell", input: { command: "Get-ChildItem" } },
        sandbox
      )
    ).resolves.toBeFalsy();
  });

  test("matches an MCP rule only on the named host server when serverIdentity is absent", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    await expect(
      matchesAllowRule(
        { kind: "mcp", toolName: "github__create_issue", serverName: "github" },
        {
          toolName: "github__create_issue",
          input: {},
          mcpServerName: "github",
          mcpServerOrigin: "host",
        },
        sandbox
      )
    ).resolves.toBeTruthy();

    // Legacy rules without serverIdentity must never match plugin, registry, or unknown origins.
    for (const origin of ["plugin", "registry", undefined] as const) {
      await expect(
        matchesAllowRule(
          {
            kind: "mcp",
            toolName: "github__create_issue",
            serverName: "github",
          },
          {
            toolName: "github__create_issue",
            input: {},
            mcpServerName: "github",
            ...(origin === undefined ? {} : { mcpServerOrigin: origin }),
          },
          sandbox
        )
      ).resolves.toBeFalsy();
    }

    // The same tool name on another server is a different rule. Assert the
    // value is a boolean, so a missing return cannot pass as a refusal.
    const otherServer = await matchesAllowRule(
      { kind: "mcp", toolName: "github__create_issue", serverName: "github" },
      {
        toolName: "github__create_issue",
        input: {},
        mcpServerName: "gitlab",
        mcpServerOrigin: "host",
      },
      sandbox
    );
    expect(otherServer).toBeDefined();
    expect(otherServer).toBeFalsy();
  });

  test("binds MCP allow rules to serverIdentity and transportDigest", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    const pluginRule = {
      kind: "mcp" as const,
      toolName: "github__create_issue",
      serverName: "github",
      serverIdentity: "install:inst-1:github",
      transportDigest: "digest-v1",
    };

    await expect(
      matchesAllowRule(
        pluginRule,
        {
          toolName: "github__create_issue",
          input: {},
          mcpServerName: "github",
          mcpServerIdentity: "install:inst-1:github",
          mcpServerOrigin: "plugin",
          mcpTransportDigest: "digest-v1",
        },
        sandbox
      )
    ).resolves.toBeTruthy();

    // Different serverIdentity with same serverName must never match.
    await expect(
      matchesAllowRule(
        pluginRule,
        {
          toolName: "github__create_issue",
          input: {},
          mcpServerName: "github",
          mcpServerIdentity: "install:inst-2:github",
          mcpServerOrigin: "plugin",
          mcpTransportDigest: "digest-v1",
        },
        sandbox
      )
    ).resolves.toBeFalsy();

    // Changed transportDigest (e.g. offline URL/command swap) must never match.
    await expect(
      matchesAllowRule(
        pluginRule,
        {
          toolName: "github__create_issue",
          input: {},
          mcpServerName: "github",
          mcpServerIdentity: "install:inst-1:github",
          mcpServerOrigin: "plugin",
          mcpTransportDigest: "digest-v2",
        },
        sandbox
      )
    ).resolves.toBeFalsy();

    // Suggesting a rule captures both serverIdentity and transportDigest.
    const suggestion = await suggestAllowRule(
      { toolName: "github__create_issue", input: {} },
      {
        persistentScope: "project",
        sandbox,
        mcpServerName: "github",
        mcpServerIdentity: "install:inst-1:github",
        mcpTransportDigest: "digest-v1",
      }
    );
    expect(suggestion?.rule).toStrictEqual(pluginRule);
  });

  test("matches host and tool rules case-insensitively and by name", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    await expect(
      matchesAllowRule(
        { kind: "host", tool: "web-fetch", host: "docs.github.com" },
        { toolName: "web-fetch", input: { url: "https://DOCS.GITHUB.COM/en" } },
        sandbox
      )
    ).resolves.toBeTruthy();

    await expect(
      matchesAllowRule(
        { kind: "tool", toolName: "create-bot" },
        { toolName: "create-bot", input: {} },
        sandbox
      )
    ).resolves.toBeTruthy();
  });

  test("matches outside-workspace path rules while rejecting .git segments", async () => {
    const root = await makeTempDir();
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    await expect(
      matchesAllowRule(
        { kind: "path", tool: "write-file", dir: outside },
        {
          toolName: "write-file",
          input: { path: join(outside, "sub/file.txt") },
        },
        sandbox
      )
    ).resolves.toBeTruthy();

    await expect(
      matchesAllowRule(
        { kind: "path", tool: "write-file", dir: outside },
        {
          toolName: "write-file",
          input: { path: join(outside, ".git/hooks/pre-commit") },
        },
        sandbox
      )
    ).resolves.toBeFalsy();
  });

  test("matchesAnyAllowRule never matches questionnaire", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });
    await expect(
      matchesAnyAllowRule(
        [{ kind: "tool", toolName: "questionnaire" }],
        { toolName: "questionnaire", input: {} },
        sandbox
      )
    ).resolves.toBeFalsy();
  });
});

describe(suggestAllowRule, () => {
  afterEach(cleanupTempDirs);

  test("never suggests a rule for questionnaire", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });

    await expect(
      suggestAllowRule(
        { toolName: "questionnaire", input: {} },
        { persistentScope: "project", sandbox }
      )
    ).resolves.toBeUndefined();
  });

  test("suggests the exact compound command", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });

    const suggestion = await suggestAllowRule(
      { toolName: "bash", input: { command: "pnpm lint && pnpm test" } },
      { persistentScope: "project", sandbox }
    );
    expect(suggestion?.rule).toStrictEqual({
      kind: "command",
      tool: "bash",
      command: "pnpm lint && pnpm test",
      cwd: root,
    });
  });

  test("never suggests a shell tool rule or an untrimmed command", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });

    const bash = await suggestAllowRule(
      { toolName: "bash", input: { command: "  echo hi  " } },
      { persistentScope: "project", sandbox }
    );
    expect(bash?.rule).toStrictEqual({
      kind: "command",
      tool: "bash",
      command: "echo hi",
      cwd: root,
    });

    const powershell = await suggestAllowRule(
      { toolName: "powershell", input: { command: "Get-ChildItem" } },
      { persistentScope: "project", sandbox }
    );
    expect(powershell?.rule.kind).toBe("command");
  });

  test("builds structured suggestions with explicit persistentScope", async () => {
    const root = await makeTempDir();
    const repo = join(root, "repo");
    const sandbox = createFakeSandbox({ cwd: repo });

    const cmd = await suggestAllowRule(
      { toolName: "bash", input: { command: "pnpm test packages/agent" } },
      { persistentScope: "project", sandbox }
    );
    expect(cmd).toStrictEqual({
      rule: {
        kind: "command",
        tool: "bash",
        command: "pnpm test packages/agent",
        cwd: repo,
      },
      persistentScope: "project",
    });

    const mcp = await suggestAllowRule(
      { toolName: "github__create_issue", input: {} },
      { persistentScope: "bot", mcpServerName: "github", sandbox }
    );
    expect(mcp).toStrictEqual({
      rule: {
        kind: "mcp",
        toolName: "github__create_issue",
        serverName: "github",
      },
      persistentScope: "bot",
    });

    const web = await suggestAllowRule(
      { toolName: "web-fetch", input: { url: "https://docs.github.com/en" } },
      { persistentScope: "bot", sandbox }
    );
    expect(web).toStrictEqual({
      rule: { kind: "host", tool: "web-fetch", host: "docs.github.com" },
      persistentScope: "bot",
    });
  });

  test("builds path suggestions outside .git and rejects .git targets", async () => {
    const root = await makeTempDir();
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    const pathSuggestion = await suggestAllowRule(
      {
        toolName: "write-file",
        input: { path: join(outside, "notes.md") },
      },
      { persistentScope: "project", sandbox }
    );
    expect(pathSuggestion?.rule.kind).toBe("path");
    expect(pathSuggestion?.persistentScope).toBe("project");

    // Never suggest a path rule targeting .git.
    const gitSuggestion = await suggestAllowRule(
      {
        toolName: "write-file",
        input: { path: join(outside, ".git/hooks/pre-commit") },
      },
      { persistentScope: "project", sandbox }
    );
    expect(gitSuggestion).toBeUndefined();
  });
});
