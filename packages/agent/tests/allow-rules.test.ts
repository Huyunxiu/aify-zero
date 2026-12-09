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
} from "../src/approval/allow-rules.js";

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

  test("matches command, mcp, host, and tool rules", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    await expect(
      matchesAllowRule(
        { kind: "command", tool: "bash", tokens: ["git", "status"] },
        { toolName: "bash", input: { command: "git status -s" } },
        sandbox
      )
    ).resolves.toBeTruthy();

    await expect(
      matchesAllowRule(
        { kind: "command", tool: "bash", tokens: ["git", "status"] },
        { toolName: "bash", input: { command: "git status && rm -rf /" } },
        sandbox
      )
    ).resolves.toBeFalsy();

    await expect(
      matchesAllowRule(
        { kind: "mcp", toolName: "github__create_issue", serverName: "github" },
        { toolName: "github__create_issue", input: {} },
        sandbox
      )
    ).resolves.toBeTruthy();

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

  test("never suggests a rule for questionnaire or dangerous/compound commands", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: root });

    await expect(
      suggestAllowRule(
        { toolName: "questionnaire", input: {} },
        { persistentScope: "project", sandbox }
      )
    ).resolves.toBeUndefined();

    await expect(
      suggestAllowRule(
        { toolName: "bash", input: { command: "pnpm lint && pnpm test" } },
        { persistentScope: "project", sandbox }
      )
    ).resolves.toBeUndefined();
  });

  test("builds structured suggestions with explicit persistentScope", async () => {
    const root = await makeTempDir();
    const sandbox = createFakeSandbox({ cwd: join(root, "repo") });

    const cmd = await suggestAllowRule(
      { toolName: "bash", input: { command: "pnpm test packages/agent" } },
      { persistentScope: "project", sandbox }
    );
    expect(cmd).toStrictEqual({
      rule: { kind: "command", tool: "bash", tokens: ["pnpm", "test"] },
      label: "pnpm test",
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
      label: "github · create_issue",
      persistentScope: "bot",
    });

    const web = await suggestAllowRule(
      { toolName: "web-fetch", input: { url: "https://docs.github.com/en" } },
      { persistentScope: "bot", sandbox }
    );
    expect(web).toStrictEqual({
      rule: { kind: "host", tool: "web-fetch", host: "docs.github.com" },
      label: "web-fetch (docs.github.com)",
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
