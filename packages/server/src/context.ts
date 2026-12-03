// oxlint-disable
import type { Language } from "@workspace/shared/constants";
import type { Logger } from "@workspace/shared/logger";

import type { AuthIdentity } from "./auth";

// 环境变量由进程入口负责加载（`apps/server` 或 Electron 传入的子进程
// env）：库模块不再按 cwd 找 `.env`，否则同一个包在不同启动目录下会连到
// 不同的数据库。

export type CreateContextOptions = {
  requestId: string;
  logger: Logger;
  /**
   * The identity the request proved, written by the authentication middleware in
   * `app.ts`. It always names one Access Token, so a handler can tell which device
   * is asking.
   */
  auth: AuthIdentity;
  /**
   * The language this request asked for, as detected by the Hono middleware in
   * `app.ts`. Always one of `SUPPORTED_LANGUAGES`, so a handler can switch on it
   * without checking it first.
   */
  language: Language;
  /**
   * The origin this request reached. A handler that answers with an address — the
   * Sign-in Link — needs it, because the document that asked may not be served
   * from an origin another device can open.
   */
  origin: string;
  /**
   * The request's own signal: it aborts when the client hangs up, so a handler
   * that keeps working after it has answered — the agent turn in
   * `session.create` outlives the response it is streaming into — has
   * something to stop it.
   */
  signal: AbortSignal;
};

export async function createContext({
  auth,
  requestId,
  logger,
  language,
  origin,
  signal,
}: CreateContextOptions) {
  return {
    auth,
    requestId,
    logger,
    language,
    origin,
    signal,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
