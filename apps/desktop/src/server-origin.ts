/**
 * API server 的地址解析与健康探针。
 *
 * 刻意不 import Electron：这些是纯函数，桌面主进程和测试都能用；
 * `utilityProcess` 的生命周期在 `server-manager.ts` 里。
 */
import { resolveApiEndpoint } from "@workspace/shared/api-endpoint";
import { BRAIN_ID_PREFIX } from "@workspace/shared/brain-access";
import { isLoopbackOrigin as isLoopbackOriginUrl } from "@workspace/shared/desktop-open";

const HEALTH_TIMEOUT_MS = 1500;

/**
 * 从 `AIFY_API_HOST` / `AIFY_API_PORT` 推出默认 origin。
 *
 * 解析规则和 server、Vite 代理共用 `@workspace/shared/api-endpoint`：
 * `AIFY_API_PORT=0` 表示端口由系统分配，此时没有可探测的固定 origin，
 * 返回 undefined（调用方只能自启，或者按 attach 处理并报错）。
 */
export const defaultServerOrigin = (): string | undefined =>
  resolveApiEndpoint().origin;

/**
 * 校验并规范化用户给出的 origin。只接受 http(s)：转发层只会向这两种
 * 协议发请求，别的 scheme 说明配置写错了。
 */
export const normalizeServerOrigin = (value: string): string => {
  const url = new URL(value);

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`API server origin must be http(s), got ${value}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("API server origin must not carry credentials");
  }

  return url.origin;
};

/**
 * origin 是否落在本机回环地址上。
 *
 * 运行期切换（`aifyDesktop.useServer`）只允许回环地址：远程 server 必须由
 * 用户通过 `AIFY_API_ORIGIN` 显式配置，避免渲染端把本机令牌发给任意主机。
 */
export const isLoopbackOrigin = (value: string): boolean => {
  // Preserve throw-on-invalid-URL behavior expected by existing callers/tests.
  const parsed = new URL(value);
  return isLoopbackOriginUrl(parsed.href);
};

/** Probe: is an Aify Zero Brain answering here with a valid `brainId` (and not a port squatter)? */
export const isServerHealthy = async (
  origin: string,
  timeoutMs: number = HEALTH_TIMEOUT_MS,
  expectedBrainId?: string
): Promise<boolean> => {
  try {
    const response = await fetch(new URL("/health", origin), {
      // A redirect from a local squatter must not turn into a probe against
      // whatever origin it points at.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return false;
    }

    const body: unknown = await response.json();

    if (typeof body !== "object" || body === null) {
      return false;
    }

    const health = body as { ok?: unknown; brainId?: unknown };
    if (health.ok !== true) {
      return false;
    }

    if (
      typeof health.brainId !== "string" ||
      !health.brainId.startsWith(BRAIN_ID_PREFIX)
    ) {
      return false;
    }

    if (
      expectedBrainId !== undefined &&
      expectedBrainId.trim().length > 0 &&
      health.brainId !== expectedBrainId.trim()
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
};
