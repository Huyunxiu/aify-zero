/**
 * 一条端到端用例的现场：临时目录、假供应商、真实的 API 子进程、Vite dev server。
 *
 * 现场按次创建，跑完就拆。失败或显式要求保留时，留在 `.e2e/runs/<时间戳>/` 里。
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadScenario, startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider, Scenario } from "@workspace/agent/testing";
import { SIGN_IN_REDEEM_PATH } from "@workspace/server/sign-in/sign-in.route";
import { SIGN_IN_TICKET_PARAM } from "@workspace/shared/constants";

/** 仓库根：本文件在 `e2e/` 下。 */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** `vp` 统一管运行：脚本从它走，不直接拼 `node_modules/.bin`。 */
const VP_BIN = join(REPO_ROOT, "node_modules", ".bin", "vp");

/** The model id the seeded provider gets when its scenario names no model. */
const FAKE_MODEL_ID = "fake-fast";

/** 端到端用例里的项目名；断言的文字就是它。 */
export const PROJECT_NAME = "E2E project";

/** 仓库里那个待改文件的初始内容。 */
const NOTES = "# Notes\n\nfirst line\nsecond line\n";

/** Recent stack-log lines to include when a stack fails to start in CI. */
const LOG_TAIL_LINES = 20;

const readLogTail = (logPath: string): string => {
  if (!existsSync(logPath)) {
    return "";
  }

  const lines = readFileSync(logPath, "utf-8").trimEnd().split("\n");

  return lines.slice(-LOG_TAIL_LINES).join("\n");
};

export type Stack = {
  readonly fake: FakeProvider;
  /** The Sign-in Link the page opens: a fresh ticket, not the printed one. */
  readonly loginUrl: string;
  /** API 的基地址；用例要读 `/timer/state` 这类只读状态时用。 */
  readonly apiUrl: string;
  /** 请求 API 用的机器凭据。 */
  readonly token: string;
  readonly projectDir: string;
  /**
   * The data directory this scene owns.
   *
   * It holds the recorded provider request bodies under
   * `sessions/<session id>/requests/<sha256>`, which is where a case reads the
   * body a step really sent when the transcript only carries its digest.
   */
  readonly dataDir: string;
  /** 拆现场。`keep` 为真时留下目录当证据。 */
  stop(options?: { readonly keep?: boolean }): Promise<void>;
};

/** 让系统挑一个空闲端口；拿不到就抛。 */
const freePort = async (): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

/**
 * 轮询一个可能还没准备好的值；`read` 可以是异步的。
 *
 * 用例也用同一个：要等的东西大多在另一个进程里，只有「再来一次」这一种问法。
 */
export const waitFor = async <T>(
  read: () => Promise<T | undefined> | T | undefined,
  what: string,
  timeoutMs = 60_000
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** 一个子进程和它的 stdout，写进日志文件的同时也留在内存里等启动信号。 */
type Child = {
  readonly output: () => string;
  readonly stop: () => Promise<void>;
};

/** A scene the caller can send one RPC to. */
export type RpcScene = {
  readonly apiUrl: string;
  readonly token: string;
};

/**
 * Call one oRPC RPC route with the scene's machine token.
 *
 * The RPC transport puts the input in a `json` field and wraps the result the
 * same way. A case uses it for the facts the screen does not show: a child
 * session id, the request facts of a step, or an Inbox Item a person cannot
 * write from the browser.
 */
export const postRpc = async (
  scene: RpcScene,
  route: string,
  body: unknown
): Promise<{ status: number; json: unknown }> => {
  const response = await fetch(`${scene.apiUrl}/api/rpc/${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${scene.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ json: body }),
  });
  return { status: response.status, json: await response.json() };
};

const startChild = (input: {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly logPath: string;
}): Child => {
  const log: string[] = [];
  const child: ChildProcess = spawn(VP_BIN, [...input.args], {
    cwd: input.cwd,
    env: input.env,
    // 单独一个进程组：拆的时候把 vite 拉起的子进程一起收掉。
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const record = (chunk: Buffer): void => {
    const text = chunk.toString("utf-8");
    log.push(text);
    writeFileSync(input.logPath, text, { flag: "a" });
  };

  child.stdout?.on("data", record);
  child.stderr?.on("data", record);

  let closed = false;
  child.once("close", () => {
    closed = true;
  });

  // A grandchild of the group keeps the inherited pipe, so it can still emit
  // after the direct child exits. Stop recording before the run directory goes
  // away, or that last chunk appends to a file that no longer exists.
  const detach = (): void => {
    child.stdout?.off("data", record);
    child.stderr?.off("data", record);
  };

  return {
    output: () => log.join(""),
    stop: async () => {
      const { pid } = child;
      if (pid === undefined || closed) {
        detach();
        return;
      }

      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          resolve();
        };

        const timer = setTimeout(() => {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, 5000);

        // A direct child can exit while descendants still hold its pipes.
        // Wait for the pipes to close before the scene directory is removed.
        child.once("close", () => {
          clearTimeout(timer);
          finish();
        });
      });

      detach();
    },
  };
};

/** 起一个临时 Git 仓库：一次提交、一个 `notes.md`，改动视图才有基线可比。 */
const createProjectRepository = (projectDir: string): void => {
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "notes.md"), NOTES);

  const git = (args: readonly string[]): void => {
    execFileSync(
      "git",
      ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args],
      { cwd: projectDir, stdio: "ignore" }
    );
  };

  git(["init", "--quiet"]);
  git(["add", "notes.md"]);
  git(["commit", "--quiet", "-m", "notes"]);
};

/**
 * The models the settings offer for one scene.
 *
 * A scenario that names several models gets one settings entry for each, in its
 * order, so a case can move a session from one to another. A scenario that
 * names none keeps the single model the older scenes assume.
 */
const modelsOf = async (
  scenario: string | Scenario | undefined
): Promise<string[]> => {
  if (scenario === undefined) {
    return [FAKE_MODEL_ID];
  }

  const script =
    typeof scenario === "string" ? await loadScenario(scenario) : scenario;

  return script.models ?? [FAKE_MODEL_ID];
};

/** 把假供应商写进设置；走真实鉴权和输入校验。 */
const seedProvider = async (input: {
  readonly apiUrl: string;
  readonly baseURL: string;
  readonly models: readonly string[];
  readonly token: string;
  readonly memoryModel?: string;
}): Promise<void> => {
  const response = await fetch(`${input.apiUrl}/api/rpc/setting/update`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.token}`,
      "content-type": "application/json",
    },
    // oRPC 的 RPC 传输把入参放在 `json` 字段里；响应也包在 `json` 里。
    body: JSON.stringify({
      json: {
        providers: [
          {
            id: "fake",
            name: "Fake",
            protocol: "chat-completions",
            baseURL: input.baseURL,
            apiKey: "sk-test",
            active: true,
            // The fake provider answers the same way for every media kind, so the model
            // declares that it reads images. Without it, a case that reads an image would
            // have the image replaced by a sentence in request assembly: the right
            // failure, but it would never reach the protocol.
            models: input.models.map((id) => ({
              id,
              name: id,
              active: true,
              modalities: { input: ["text", "image"], output: ["text"] },
            })),
          },
        ],
        ...(input.memoryModel === undefined
          ? {}
          : {
              memoryModel: {
                providerId: "fake",
                modelId: input.memoryModel,
              },
            }),
      },
    }),
  });

  if (!response.ok) {
    throw new Error(
      `failed to seed the provider: ${response.status} ${await response.text()}`
    );
  }
};

/**
 * Give the Default Bot one MCP server, through the public API.
 *
 * A case needs this to reach a Tool whose approval the host asks for: no
 * built-in Tool asks under any policy, and only an MCP Tool can. The server
 * declares its Tools with no annotation and does not auto-approve, so the host
 * asks before it runs one.
 *
 * It goes through the same authenticated route the Bot settings page uses, so
 * the case reads and writes only what a person can.
 */
export const addDefaultBotMcpServer = async (input: {
  readonly apiUrl: string;
  readonly token: string;
  readonly server: {
    readonly id: string;
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
  };
}): Promise<void> => {
  const response = await fetch(`${input.apiUrl}/api/rpc/bot/update`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.token}`,
      "content-type": "application/json",
    },
    // The oRPC RPC transport carries the input in `json` and the answer too.
    body: JSON.stringify({
      json: {
        botId: "default",
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: input.server.id,
              name: input.server.name,
              enabled: true,
              autoApprove: false,
              // Declared to the model, so the child calls it by its own name
              // instead of routing through `call-tool`.
              exposure: "direct",
              transport: {
                type: "stdio",
                command: input.server.command,
                args: [...input.server.args],
                env: {},
              },
            },
          ],
        },
      },
    }),
  });

  if (!response.ok) {
    throw new Error(
      `failed to add the MCP server: ${response.status} ${await response.text()}`
    );
  }
};

/**
 * 起一整套现场，等它真的能服务请求。
 *
 * `scenario` 换假供应商的剧本：主流程要工具，批处理用例要一段够长的流，
 * 好让后两条消息在第一次运行还没结束时排进队列。日程用例要在运行时算出一个
 * 「下一个整分」，所以这里也收场次对象本身。
 */
export async function startStack(
  input: {
    readonly scenario?: string | Scenario;
    /** A scenario model that Run Progress must use as its sidecar model. */
    readonly memoryModel?: string;
  } = {}
): Promise<Stack> {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  // Parallel workers can start in the same millisecond; the suffix keeps each
  // run directory and its database, home, and log paths separate.
  const runId = `${stamp}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const runDir = join(REPO_ROOT, ".e2e", "runs", runId);
  const projectDir = join(runDir, "project");
  const logsDir = join(runDir, "logs");
  const dataDir = join(runDir, "data");

  mkdirSync(logsDir, { recursive: true });
  mkdirSync(join(runDir, "home"), { recursive: true });
  mkdirSync(join(runDir, "db"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  createProjectRepository(projectDir);

  const [apiPort, webPort] = await Promise.all([freePort(), freePort()]);
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(runDir, "home"),
    AIFY_API_HOST: "127.0.0.1",
    AIFY_API_PORT: String(apiPort),
    AIFY_WEB_PORT: String(webPort),
    AIFY_SANDBOX_ADAPTER: "host",
    DATABASE_URL: `file:${join(runDir, "db", "app.db")}`,
    // The data directory sits inside this run: a case reads the recorded request
    // bodies from it, while HOME is only what the tools see.
    AIFY_DATA_DIR: dataDir,
    // 空串按「没有设置」处理：开发机上导出过的 API 源不能盖掉这次挑的端口，
    // 否则 Vite 会把请求代理到另一个 API，而断言还在看测试进程里的假供应商。
    AIFY_API_ORIGIN: "",
  };
  const apiEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    // 显式给出页面的源：server 就不必在启动时探测 Vite 在不在，登录链接也不会
    // 因为「探测超时」而指回 API 自己。
    AIFY_WEB_ORIGIN: webUrl,
    // 定时器用例要在一分钟内看到一次到点：扫描间隔降到 1 秒，而定时器本身的
    // 60 秒下限不动——那是契约的一部分，用例就该真的等满一分钟。
    AIFY_TIMER_SCAN_MS: "1000",
  };

  const fake = await startFakeProvider({
    scenario: input.scenario ?? "edit-then-answer",
  });
  // 先起页面，等它真能服务请求，再起 API：链接里的源是确定的，页面也早就绪。
  const web = startChild({
    args: ["run", "web#dev"],
    cwd: REPO_ROOT,
    env: baseEnv,
    logPath: join(logsDir, "web.log"),
  });

  let api: Child | undefined;

  const stop = async (stopOptions: { readonly keep?: boolean } = {}) => {
    await Promise.all([api?.stop(), web.stop()]);
    await fake.close();
    if (!stopOptions.keep) {
      rmSync(runDir, { recursive: true, force: true });
    }
  };

  try {
    await waitFor(async () => {
      let response: Response | undefined;
      try {
        response = await fetch(webUrl);
      } catch {
        response = undefined;
      }
      return response?.ok === true ? true : undefined;
    }, "the web dev server");

    const apiChild = startChild({
      args: ["exec", "tsx", "apps/server/src/index.ts"],
      cwd: REPO_ROOT,
      env: apiEnv,
      logPath: join(logsDir, "api.log"),
    });
    api = apiChild;

    // A standalone server prints one Sign-in Ticket on every start. It buys one
    // exchange, so the seeding calls spend it and the page gets a fresh one.
    const printedUrl = await waitFor(
      () => /\[auth\] sign in: (\S+)/u.exec(apiChild.output())?.[1],
      "the sign-in link printed by the API"
    );

    const redeemTicket = async (ticket: string): Promise<string> => {
      const response = await fetch(`${apiUrl}${SIGN_IN_REDEEM_PATH}`, {
        body: JSON.stringify({ name: "e2e" }),
        headers: {
          authorization: `Bearer ${ticket}`,
          "content-type": "application/json",
        },
        method: "POST",
      });

      if (!response.ok) {
        throw new Error(
          `the API refused the ticket: ${String(response.status)}`
        );
      }

      const body = (await response.json()) as { token: string };

      return body.token;
    };

    const token = await redeemTicket(
      new URL(printedUrl).searchParams.get(SIGN_IN_TICKET_PARAM) ?? ""
    );

    // One more ticket for the page, from the device the exchange just signed in.
    // This is the REST surface: the plain input, no oRPC envelope.
    const minted = await fetch(`${apiUrl}/api/openapi/auth/tickets`, {
      body: JSON.stringify({ name: "e2e page" }),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
    });

    if (!minted.ok) {
      throw new Error(`the API refused the mint: ${String(minted.status)}`);
    }

    const { url } = (await minted.json()) as { url: string };
    const loginUrl = url;

    await seedProvider({
      apiUrl,
      baseURL: fake.baseURL,
      models: await modelsOf(input.scenario),
      token,
      ...(input.memoryModel === undefined
        ? {}
        : { memoryModel: input.memoryModel }),
    });

    return { fake, loginUrl, apiUrl, token, projectDir, dataDir, stop };
  } catch (error) {
    await stop({ keep: true });
    const logTails = ["web.log", "api.log"]
      .map((name) => {
        const tail = readLogTail(join(logsDir, name));

        return tail === "" ? undefined : `--- ${name} ---\n${tail}`;
      })
      .filter((entry): entry is string => entry !== undefined);
    const details = logTails.length === 0 ? "" : `\n${logTails.join("\n")}`;

    throw new Error(
      `the stack did not come up; logs are in ${runDir}${details}`,
      {
        cause: error,
      }
    );
  }
}
