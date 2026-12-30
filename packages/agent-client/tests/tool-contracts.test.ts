import { describe, expect, test } from "vitest";

import type { AgentToolSet } from "../src/tool-contracts";

const names = [
  "create-bot",
  "delete-file",
  "edit-file",
  "get-bot",
  "glob",
  "grep",
  "read-file",
  "write-file",
  "web-fetch",
  "load-skill",
  "job-output",
  "job-list",
  "job-kill",
  "list-bots",
  "questionnaire",
  "bash",
  "powershell",
  "task",
  "create-subagent",
  "list-agents",
  "send-message",
  "stop-agent",
  "update-bot",
  "search-tools",
  "call-tool",
  "memory-list",
  "memory-read",
  "memory-write",
  "memory-edit",
  "memory-delete",
  "search-transcripts",
  "read-transcript",
  "present-deliverable",
  "trace-overview",
  "trace-query",
  "trace-inspect",
] as const satisfies readonly (keyof AgentToolSet)[];

// 集合是双向的：少一个名字，`names` 不满足 `keyof`；多一个名字，`Missing`
// 不是 `never`。两边的类型检查都在编译期完成。
type Missing = Exclude<keyof AgentToolSet, (typeof names)[number]>;
const complete: Missing extends never ? true : false = true;

describe("tool contracts", () => {
  test("covers every tool name exactly once", () => {
    expect(names).toHaveLength(36);
    expect(new Set(names).size).toBe(names.length);
    expect(complete).toBeTruthy();
  });
});
