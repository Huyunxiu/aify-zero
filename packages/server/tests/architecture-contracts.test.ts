import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  APPROVAL_POLICIES,
  DEFAULT_APPROVAL_POLICY,
} from "@workspace/agent-client";
import { bot_table, session_table } from "@workspace/db";
import { describe, expect, test } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const byAlpha = (left: string, right: string) => left.localeCompare(right);

function packageDeps(pkgDir: string): string[] {
  const pkgPath = path.join(REPO_ROOT, pkgDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ];
}

describe("cross-package architecture contracts", () => {
  test("db approval policy columns stay aligned with @workspace/agent-client", () => {
    expect(
      [...bot_table.defaultApprovalPolicy.enumValues].toSorted(byAlpha)
    ).toStrictEqual([...APPROVAL_POLICIES].toSorted(byAlpha));
    expect(
      [...session_table.approvalPolicy.enumValues].toSorted(byAlpha)
    ).toStrictEqual([...APPROVAL_POLICIES].toSorted(byAlpha));
    expect(bot_table.defaultApprovalPolicy.default).toBe(
      DEFAULT_APPROVAL_POLICY
    );
    expect(session_table.approvalPolicy.default).toBe(DEFAULT_APPROVAL_POLICY);
  });

  test("packages/db does not depend on protocol, agent, server, or ui packages", () => {
    const deps = packageDeps("packages/db");
    for (const forbidden of [
      "@workspace/agent-client",
      "@workspace/agent",
      "@workspace/server",
      "@workspace/ui",
    ]) {
      expect(deps).not.toContain(forbidden);
    }
  });

  test("packages/agent-client stays isolated from runtime and UI packages", () => {
    const deps = packageDeps("packages/agent-client");
    for (const forbidden of [
      "@workspace/agent",
      "@workspace/server",
      "@workspace/db",
      "@workspace/ui",
    ]) {
      expect(deps).not.toContain(forbidden);
    }
  });

  test("packages/agent does not depend on server or ui packages", () => {
    const deps = packageDeps("packages/agent");
    for (const forbidden of ["@workspace/server", "@workspace/ui"]) {
      expect(deps).not.toContain(forbidden);
    }
  });

  test("packages/sandbox does not depend on agent, server, or ui packages", () => {
    const deps = packageDeps("packages/sandbox");
    for (const forbidden of [
      "@workspace/agent",
      "@workspace/server",
      "@workspace/ui",
    ]) {
      expect(deps).not.toContain(forbidden);
    }
  });

  test("context-breakdown deterministic sorting never uses localeCompare", () => {
    const dir = path.join(REPO_ROOT, "packages/agent/src/context-breakdown");
    const hits: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) {
        continue;
      }
      const text = readFileSync(path.join(dir, entry.name), "utf-8");
      if (text.includes(".localeCompare(")) {
        hits.push(entry.name);
      }
    }
    expect(hits).toStrictEqual([]);
  });
});
