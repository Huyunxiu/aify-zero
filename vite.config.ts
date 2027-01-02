import path from "node:path";

import ultracite from "ultracite/oxfmt";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";
import remix from "ultracite/oxlint/remix";
import vitest from "ultracite/oxlint/vitest";
import { defineConfig } from "vite-plus";
import { configDefaults } from "vitest/config";

/** Scratch probes under `.e2e` are opt-in so routine gates stay on the real suite. */
const includeScratchTests = process.env.AIFY_TEST_SCRATCH === "1";

export default defineConfig({
  fmt: {
    ...ultracite,
    ignorePatterns: [
      ".claude/**",
      ".agents/**",
      "packages/ui/src/routeTree.gen.ts",
      "packages/db/src/migrations",
      // 冒烟测试用的 MCP 服务器是独立运行脚本，保持自己的写法，不参与格式化。
      "packages/agent/tests/mcp/fixtures/**",
      // The end-to-end MCP server is a standalone script too.
      "e2e/fixtures/**",
      // The verify-guide MCP server is a standalone script as well.
      "docs/verify-aify-zero/fixtures/**",
      "packages/ui/src/components/**.tsx",
      "packages/ui/src/blocks/transcript/message.tsx",
      "packages/ui/src/blocks/transcript/conversation.tsx",
    ],
  },
  lint: {
    extends: [core, react, remix, vitest],
    ignorePatterns: [
      ".claude/**",
      ".agents/**",
      // 这份配置故意跨 app 引用 apps/web/vite.shared.ts，落在 desktop 的
      // tsconfig 项目边界之外（TS6059/TS6307），类型感知 lint 无法把它
      // 归属到任何项目；格式化仍然覆盖它。
      "apps/desktop/vite.renderer.config.mts",
      "packages/db/src/migrations",
      // 冒烟测试用的 MCP 服务器是运行脚本，不参与类型感知检查。
      "packages/agent/tests/mcp/fixtures/**",
      // The end-to-end MCP server is a script: it has no types to read.
      "e2e/fixtures/**",
      // Standalone CLI shim launching the compiled Worker bundle.
      "packages/worker/bin/**",
      // The verify-guide MCP server is a script too.
      "docs/verify-aify-zero/fixtures/**",
      "packages/ui/src/components/**.tsx",
      "packages/ui/src/blocks/transcript/message.tsx",
      "packages/ui/src/blocks/transcript/conversation.tsx",
    ],
    options: { typeAware: true, typeCheck: true },
    rules: {
      "react/rules-of-hooks": "error",
      "class-methods-use-this": "allow",
      "func-style": "allow",
      "import/no-named-as-default": "allow",
      "max-classes-per-file": "allow",
      "oxc/no-barrel-file": "allow",
      "promise/avoid-new": "allow",
      "promise/prefer-await-to-callbacks": "allow",
      "promise/prefer-await-to-then": "allow",
      "typescript/consistent-type-definitions": "allow",
      "typescript/no-explicit-any": "allow",
      "typescript/no-unsafe-type-assertion": "allow",
      "sort-keys": "allow",
      "typescript/strict-boolean-expressions": "allow",
      "unicorn/no-abusive-eslint-disable": "allow",
      "no-nested-ternary": "allow",
      "unicorn/no-nested-ternary": "allow",
      "unicorn/prefer-ternary": "allow",
      "no-plusplus": "allow",
      "no-negated-condition": "allow",
      "unicorn/no-negated-condition": "allow",
      "typescript/no-redundant-type-constituents": "allow",
      "typescript/consistent-return": "allow",
      "typescript/no-unsafe-assignment": "allow",
      "no-use-before-define": "allow",
      "typescript/promise-function-async": "allow",
      "typescript/prefer-nullish-coalescing": "allow",
      "prefer-template": "allow",
      complexity: "allow",
      "require-unicode-regexp": "allow",
      "unicorn/prefer-string-replace-all": "allow",
      "no-bitwise": "allow",
      "typescript/strict-void-return": "allow",
      "typescript/no-misused-promises": "allow",
      "typescript/no-non-null-assertion": "allow",
      "typescript/no-floating-promises": "allow",
      "typescript/no-confusing-void-expression": "allow",
      "typescript/no-empty-object-type": "allow",
      "typescript/ban-types": "allow",
      "typescript/no-unsafe-argument": "allow",
      "typescript/no-empty-interface": "allow",
      "unicorn/filename-case": "allow",
      "unicorn/empty-brace-spaces": "allow",
      // An explicit `undefined` argument can be required by a React type or
      // change a call's arity. Do not erase arguments or arrow-function bodies.
      "unicorn/no-useless-undefined": [
        "error",
        { checkArguments: false, checkArrowFunctionBody: false },
      ],
    },
  },
  resolve: {
    // Match `packages/ui/tsconfig.json` and `apps/web/vite.shared.ts` so Vitest
    // resolves both `.ts` and `.tsx` modules under `@workspace/ui/*`.
    alias: {
      "@workspace/ui": path.resolve(import.meta.dirname, "packages/ui/src"),
    },
  },
  test: {
    // Passing server tests print a line for each request. Show only failures and the
    // summary so the full test output stays readable.
    silent: "passed-only",
    // `.delta`、`.agents/worktrees` 和 `.pnpm-store` 里都有仓库的完整副本；测试
    // 扫描会连它们一起跑，结果是同一份测试在别人的代码上跑两遍（副本没有
    // node_modules，或对着旧代码）。排除掉这些副本。
    exclude: [
      ...configDefaults.exclude,
      "**/.delta/**",
      "**/.claude/worktrees/**",
      "**/.agents/worktrees/**",
      "**/.pnpm-store/**",
      // Evidence and audit probes live under the ignored `.e2e` root.
      ...(includeScratchTests ? [] : ["**/.e2e/**"]),
    ],
  },
  run: {
    cache: false,
  },
  staged: {
    "*": "vp check --fix",
    // A new or changed comment is English (docs/agents/language.md). Comments a change
    // does not touch keep the language of the file, which is why this reads the diff.
    "*.{ts,tsx}": "tsx scripts/check-comment-language.ts",
  },
});
