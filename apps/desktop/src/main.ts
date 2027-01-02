import { existsSync } from "node:fs";
import path from "node:path";
import util from "node:util";

import { resolveApiEndpoint } from "@workspace/shared/api-endpoint";
import type { ApiServerStatus } from "@workspace/shared/api-status";
import {
  APP_SCHEME,
  APP_URL,
  isAppUrl,
  SANDBOX_SCHEME,
} from "@workspace/shared/app-url";
import { EPHEMERAL_WHEN_LOOPBACK_ENV } from "@workspace/shared/brain-access";
import {
  IPC_CHANNELS,
  inDevelopment,
  RIPGREP_PATH_ENV,
} from "@workspace/shared/constants";
import { UpdatePreferencesPatchSchema } from "@workspace/shared/desktop-update";
import type { DesktopUpdateSnapshot } from "@workspace/shared/desktop-update";
import { logger as Logger } from "@workspace/shared/logger";
import { HOST_VERSION_ENV } from "@workspace/shared/plugin";
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  protocol,
  shell,
} from "electron";
import {
  installExtension,
  REACT_DEVELOPER_TOOLS,
} from "electron-devtools-installer";
import log from "electron-log/main";
import started from "electron-squirrel-startup";
import { ipcMain } from "electron/main";

import { ipcContext } from "@/ipc/context";

import { installExternalOpenIpc } from "./external-open/ipc";
import { createMacOsPlatformAdapter } from "./external-open/macos-provider";
import {
  createFallbackPlatformAdapter,
  ExternalOpenService,
} from "./external-open/service";
import { resolveDesktopLanguage, setDesktopLanguage } from "./i18n";
import { OutboxConnection } from "./outbox/connection";
import {
  createAppProtocolHandler,
  createSandboxProtocolHandler,
  registerAppScheme,
} from "./protocol";
import { resolveRendererToken } from "./renderer-token";
import { DesktopServer } from "./server-manager";
import { isLoopbackOrigin, normalizeServerOrigin } from "./server-origin";
import { readShellToken, rememberShellToken } from "./shell-token";
import { startupTokenEnvironment } from "./startup-token";
import { createTray, updateTrayMenu } from "./tray";
import type { TrayActions } from "./tray";
import { DesktopUpdateManager } from "./updater";
import { installWindowPoliciesForApp } from "./window-guards";

/** 退出中：托盘和窗口的关闭处理都看它，别把清理阶段当成用户操作。 */
let isQuitting = false;

log.initialize();
log.scope.labelPadding = false;
log.transports.console.format =
  "[{iso}] [{processType}] [{scope}] [{level}] {text}";
log.transports.file.format = ({ data, level, message }) => {
  const text = util.format(...data);

  return [
    JSON.stringify({
      timestamp: message.date.toISOString(),
      processType: message.variables?.processType,
      scope: message.scope,
      level,
      text,
    }),
  ];
};
// 10MB
log.transports.file.maxSize = 10 * 1024 * 1024;
Logger.createLogger = ({ scope }) => ({
  ...Logger,
  ...log.scope(scope),
});
Object.assign(console, log.functions);

const logger = Logger.createLogger({ scope: "main.js" });

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

/**
 * 必须在 app ready 之前注册，否则 Chromium 不会把 aify-app:// 当作标准源。
 * 调用点在下面的单实例分支里：第二个实例不应该再注册协议或启动 server。
 */
const isDev = !app.isPackaged;

/**
 * 开发和生产默认都走 aify-app://：开发期协议 handler 反代 Vite，生产期
 * 读打包产物。`AIFY_APP_PROTOCOL=0` 是排障用的逃生口，直接加载 Vite URL。
 */
const useProtocol = !isDev || process.env.AIFY_APP_PROTOCOL !== "0";

/**
 * 迁移目录：打包后是随包携带的 `Resources/migrations`，开发期直接指向仓库里的
 * 迁移文件。server-entry 被打包进 `.vite/build`，`@workspace/db` 默认的「与本
 * 模块同级的 migrations」在那里不成立，所以两种形态都要显式指定。
 */
const migrationsDirectory = app.isPackaged
  ? path.join(process.resourcesPath, "migrations")
  : path.resolve(app.getAppPath(), "../../packages/db/src/migrations");

/**
 * Built-in Plugins directory: packaged builds read the staged copy inside
 * `Resources/resources/builtin-plugins`, while development reads `plugins/`
 * directly from the repository checkout.
 */
const builtInPluginsDirectory = app.isPackaged
  ? path.join(process.resourcesPath, "resources", "builtin-plugins")
  : path.resolve(app.getAppPath(), "../../plugins");

/**
 * 渲染端看到的最新 server 状态。新窗口加载完成时补发一次，避免错过启动
 * 阶段的推送。
 */
let currentServerStatus: ApiServerStatus = { state: "starting" };

const publishServerStatus = (status: ApiServerStatus): void => {
  currentServerStatus = status;

  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.SERVER_STATUS, status);
    }
  }
};

/**
 * API server 的生命周期。默认自启内置 server；`AIFY_API_ORIGIN` 或
 * `AIFY_SERVER_MODE` 可以让它改成一个已经在跑的独立 server。
 */
const server = new DesktopServer({
  log: (message) => {
    logger.info(message);
  },
  // 开发期给 `dev:server` 一点启动时间；打包后只探一次，不拖慢冷启动。
  probeAttempts: isDev ? 5 : 1,
  probeDelayMs: 250,
  onStatus: publishServerStatus,
  // 延迟到真正需要时解析：模块加载阶段不碰用户目录，失败会走 whenReady
  // 里的统一错误弹窗。
});

/**
 * 内置 server 子进程的环境。
 *
 * 迁移目录两种形态都传：子进程的启动迁移和 `dev:server` 走同一条路径。开发期
 * 还要显式给 `DATABASE_URL`，否则子进程会落到 `~/.aify-zero`，和 `dev:server`
 * 使用的 checkout 根部 `local.db` 不是同一个库。
 */
const serverEnvironment = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // A shell with no token of its own is the device that needs one: without this
    // request the server mints nothing, so the window has no credential to
    // present and the outbox upgrade answers 401.
    ...startupTokenEnvironment(readShellToken()),
    AIFY_MIGRATIONS_DIR: migrationsDirectory,
    AIFY_BUILTIN_PLUGINS_DIR: builtInPluginsDirectory,
    [HOST_VERSION_ENV]: app.getVersion(),
  };

  if (
    !app.isPackaged &&
    (env.DATABASE_URL === undefined || env.DATABASE_URL === "")
  ) {
    env.DATABASE_URL = `file:${path.resolve(app.getAppPath(), "../../local.db")}`;
  }

  return env;
};

/** 开发期的前端 dev server 地址；生产为 undefined。 */
const rendererDevUrl = (): string | undefined => {
  const explicit = process.env.AIFY_WEB_DEV_URL;
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }

  // Forge 只在 serve 时注入真实 URL；用 typeof 读取，生产构建里即使
  // 这个标识不存在也不会抛 ReferenceError。Vite 绑在 127.0.0.1，而 Forge
  // 给出的地址是 localhost，这里统一成同一个 origin，避免 IPv6 解析歧义。
  if (typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== "string") {
    return undefined;
  }

  try {
    const url = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    if (url.hostname === "localhost") {
      url.hostname = "127.0.0.1";
    }
    return url.origin;
  } catch {
    return undefined;
  }
};
/** Forge renderer 构建产物目录（开发期在 .vite，打包后在 asar 内）。 */
const rendererRoot = (): string =>
  // oxlint-disable-next-line unicorn/prefer-module
  path.join(__dirname, "../renderer", MAIN_WINDOW_VITE_NAME);

/**
 * 只信任应用文档源；开发期另外信任实际加载的 Vite origin。
 */
const isTrustedDocument = (url: string | undefined): boolean => {
  if (url === undefined) {
    return false;
  }
  if (isAppUrl(url)) {
    return true;
  }

  const dev = rendererDevUrl();
  if (!isDev || dev === undefined) {
    return false;
  }

  try {
    return new URL(url).origin === new URL(dev).origin;
  } catch {
    return false;
  }
};

const preloadScriptPath = (): string => {
  // oxlint-disable-next-line unicorn/prefer-module
  const dirname = __dirname;
  return path.join(dirname, "preload.cjs");
};

const baseWindowOptions = () => ({
  titleBarStyle: "hiddenInset" as const,
  // The main title bar row centres at y=32: an 8px island inset plus a 48px
  // bar. The lights are 14px high, so y=25 puts their centre on that row.
  trafficLightPosition: { x: 18, y: 25 },
  vibrancy: "under-window" as const,
  visualEffectState: "active" as const,
  webPreferences: {
    contextIsolation: true,
    devTools: inDevelopment,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    preload: preloadScriptPath(),
  },
});

const installExtensions = async () => {
  const startedAt = Date.now();

  try {
    const result = await installExtension(REACT_DEVELOPER_TOOLS);
    logger.info(
      `[startup] extensions ready in ${Date.now() - startedAt}ms (${result.name})`
    );
  } catch {
    logger.warn("[startup] failed to install extensions");
  }
};

const buildWindow = (): BrowserWindow => {
  const mainWindow = new BrowserWindow({
    ...baseWindowOptions(),
    height: 900,
    width: 1400,
  });

  // ipcContext 的 getter 在 ipc/handler 的模块求值时就会读 mainWindow，
  // 所以窗口必须先于 setupIpcServer() 创建。
  ipcContext.setMainWindow(mainWindow);

  // 关窗不退出：进程要留在托盘里，定时器和发件箱才继续跑。真正退出走托盘
  // 菜单或系统的退出命令，那时 `isQuitting` 已经是 true。
  mainWindow.on("close", (event) => {
    if (isQuitting) {
      return;
    }

    event.preventDefault();
    mainWindow.hide();
  });

  return mainWindow;
};

const showWindow = (mainWindow: BrowserWindow): void => {
  const url = useProtocol ? APP_URL : rendererDevUrl();
  if (url === undefined) {
    throw new Error(
      "Renderer URL is unavailable: start the app through electron-forge start, or set AIFY_WEB_DEV_URL."
    );
  }
  const loadStartedAt = Date.now();
  mainWindow.webContents.once("did-finish-load", () => {
    logger.info(`[startup] renderer loaded in ${Date.now() - loadStartedAt}ms`);
  });
  void mainWindow.loadURL(url);
};

const createWindow = (): BrowserWindow => {
  const mainWindow = buildWindow();
  showWindow(mainWindow);
  return mainWindow;
};

/** 托盘和通知连接；两者都随应用活到退出。 */
let tray: ReturnType<typeof createTray> | undefined;
let notifier: OutboxConnection | undefined;
let updater: DesktopUpdateManager | undefined;
let lastTrayUpdateKey = "";

/**
 * 一个图标文件的落点。
 *
 * 打包后 `__dirname` 在应用目录里，图标在 `resources/icons`；开发期两者都在
 * 仓库里，图标比 `.vite/build` 高一层。托盘图标和 dock 图标因此共用这一段。
 *
 * @param file - `resources/icons` 下的文件名。
 */
const iconPath = (file: string): string => {
  // oxlint-disable-next-line unicorn/prefer-module
  const dirname = __dirname;

  return app.isPackaged
    ? path.join(dirname, "../../../resources/icons", file)
    : path.join(dirname, "../../resources/icons", file);
};

/** 把一个窗口拿到前台：最小化的先还原，再显示并聚焦。 */
const focusWindow = (window: BrowserWindow): void => {
  if (window.isMinimized()) {
    window.restore();
  }

  window.show();
  window.focus();
};

/** 把主窗口拿出来；托盘点击和 macOS 的 activate 都走它。 */
const showExistingWindow = (): void => {
  const [existing] = BrowserWindow.getAllWindows();

  if (existing === undefined) {
    createWindow();

    return;
  }

  focusWindow(existing);
};

/**
 * 用户点了发件箱的通知：把窗口拿出来，再让界面切到那个会话。
 *
 * 窗口可能是刚建的，这时页面还没加载完；等 `did-finish-load` 再送，否则事件
 * 在渲染端还没有监听者时就丢了。
 */
const openSession = (sessionId: string): void => {
  const [existing] = BrowserWindow.getAllWindows();
  const window = existing ?? createWindow();

  focusWindow(window);

  const send = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.OPEN_SESSION, sessionId);
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", send);
  } else {
    send();
  }
};

const trayUpdateKey = (snapshot: DesktopUpdateSnapshot): string => {
  const { status } = snapshot;
  if (status.state === "downloading") {
    return `downloading:${status.version}:${Math.round(status.progress.percent)}`;
  }
  if (
    status.state === "available" ||
    status.state === "verifying" ||
    status.state === "ready"
  ) {
    return `${status.state}:${status.version}`;
  }
  return status.state;
};

const currentTrayActions = (): TrayActions => ({
  onOpen: showExistingWindow,
  onQuit: () => {
    app.quit();
  },
  ...(updater === undefined
    ? {}
    : {
        update: {
          status: updater.getSnapshot().status,
          onCheckForUpdates: () => {
            showExistingWindow();
            void updater?.check().catch((error: unknown) => {
              logger.warn("Tray update check failed", error);
            });
          },
          onDownloadUpdate: () => {
            void updater?.download().catch((error: unknown) => {
              logger.warn("Tray update download failed", error);
            });
          },
          onInstallUpdate: () => {
            void updater?.install().catch((error: unknown) => {
              logger.warn("Tray update install failed", error);
            });
          },
        },
      }),
});

const publishUpdateSnapshot = (snapshot: DesktopUpdateSnapshot): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.UPDATE_STATE, snapshot);
    }
  }

  if (tray !== undefined) {
    const nextKey = trayUpdateKey(snapshot);
    if (nextKey !== lastTrayUpdateKey) {
      lastTrayUpdateKey = nextKey;
      updateTrayMenu(tray, currentTrayActions());
    }
  }
};

/** Stop background services before normal quit or Squirrel.Mac relaunch. */
const stopBackgroundServices = async (): Promise<void> => {
  updater?.stop();
  notifier?.stop();
  notifier = undefined;
  tray?.destroy();
  tray = undefined;

  try {
    await server.stop();
  } catch (error) {
    logger.error("Failed to stop the API server", error);
  }
};

/** Assert that an IPC call comes from a trusted main frame. */
const assertTrustedFrame = (
  event: Electron.IpcMainInvokeEvent,
  action: string
): void => {
  const frame = event.senderFrame;
  if (
    frame === null ||
    frame !== event.sender.mainFrame ||
    !isTrustedDocument(frame.url)
  ) {
    throw new Error(`Rejected ${action} from an untrusted renderer`);
  }
};

/** Register desktop auto-updater IPC handlers. */
const installUpdateIpc = (manager: DesktopUpdateManager): void => {
  ipcMain.handle(IPC_CHANNELS.UPDATE_GET_STATE, (event) => {
    assertTrustedFrame(event, "update getState request");
    return manager.getSnapshot();
  });
  ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, async (event) => {
    assertTrustedFrame(event, "update check request");
    return await manager.check();
  });
  ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD, async (event) => {
    assertTrustedFrame(event, "update download request");
    return await manager.download();
  });
  ipcMain.handle(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD, async (event) => {
    assertTrustedFrame(event, "update cancelDownload request");
    return await manager.cancelDownload();
  });
  ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, async (event) => {
    assertTrustedFrame(event, "update install request");
    await manager.install();
  });
  ipcMain.handle(
    IPC_CHANNELS.UPDATE_SET_PREFERENCES,
    async (event, patch: unknown) => {
      assertTrustedFrame(event, "update setPreferences request");
      const validated = UpdatePreferencesPatchSchema.parse(patch);
      return await manager.setPreferences(validated);
    }
  );
};

/**
 * 渲染端说界面语言变了：托盘菜单跟着换。
 *
 * 语言先按系统给一个默认值（`app.getLocale()`），渲染端加载完再推一次准的；
 * 两边不一致时以推过来的为准。
 */
const installLanguageIpc = (): void => {
  ipcMain.on(IPC_CHANNELS.LANGUAGE, (event, language: unknown) => {
    const frame = event.senderFrame;

    if (
      frame === null ||
      frame !== event.sender.mainFrame ||
      typeof language !== "string"
    ) {
      return;
    }

    setDesktopLanguage(language);

    if (tray !== undefined) {
      updateTrayMenu(tray, currentTrayActions());
    }
  });
};

const setupIpcServer = async () => {
  const { rpcHandler } = await import("./ipc/handler");

  ipcMain.on(IPC_CHANNELS.START_IPC_SERVER, (event) => {
    const frame = event.senderFrame;
    if (
      frame === null ||
      frame !== event.sender.mainFrame ||
      !isTrustedDocument(frame.url)
    ) {
      logger.warn("Rejected desktop IPC from an untrusted renderer");
      return;
    }

    const [serverPort] = event.ports;

    rpcHandler.upgrade(serverPort);
    serverPort.start();
  });
};

// macOS-only. The Dock takes the icon from the app bundle, so only development needs a
// runtime override: the bundle that runs there is Electron's own.
const setupMacDockIcon = () => {
  if (app.isPackaged || process.platform !== "darwin" || !app.dock) {
    return;
  }

  app.dock.setIcon(iconPath("icon.png"));
};

// Puts the ripgrep shipped in extraResource ahead of whatever the user has on
// PATH, and tells the bundled server where it is. The env var is what the
// agent's grep/glob tools actually resolve; PATH stays as a fallback for child
// processes that shell out to `rg` directly.
const setupBundledRipgrep = () => {
  // oxlint-disable-next-line unicorn/prefer-module
  const dirname = __dirname;

  const rgDirectory = app.isPackaged
    ? path.join(process.resourcesPath, "resources", "bin")
    : path.join(dirname, "../../resources/bin");
  const rgBinary = path.join(
    rgDirectory,
    process.platform === "win32" ? "rg.exe" : "rg"
  );

  if (!existsSync(rgBinary)) {
    logger.warn(`Bundled ripgrep not found at ${rgBinary}`);
    return;
  }

  // Keep an explicit override; otherwise advertise the bundled binary. A
  // stale value that no longer exists falls through to PATH, where the bundled
  // directory now comes first.
  process.env[RIPGREP_PATH_ENV] ??= rgBinary;
  process.env.PATH = `${rgDirectory}${path.delimiter}${process.env.PATH ?? ""}`;
};

/**
 * Hand the renderer the WebSocket addresses.
 *
 * The desktop document origin is `aify-app://`, which has no matching WebSocket
 * scheme, so the renderer needs a real `ws://` address. The main process adds no
 * credential to the upgrade: the renderer offers its own Access Token as a
 * subprotocol, exactly as a browser does.
 *
 * @param waitForOrigin - Waits for the server; the renderer asks before it is up.
 */
const installChannelIpc = (
  waitForOrigin: () => Promise<string | undefined>
): void => {
  const registerSocketUrl = (channel: string, pathname: string): void => {
    ipcMain.handle(channel, async (event) => {
      const frame = event.senderFrame;

      if (
        frame === null ||
        frame !== event.sender.mainFrame ||
        !isTrustedDocument(frame.url)
      ) {
        throw new Error(
          "Rejected socket URL request from an untrusted renderer"
        );
      }

      // 窗口一出来渲染端就会问地址，通常比 server 就绪早。这里等它，而不是
      // 让渲染端拿着一个错误反复重试。
      const origin = server.origin ?? (await waitForOrigin());

      if (origin === undefined) {
        // 真的没起来：启动失败会走 onElectronReady 的弹窗，这里只回一次错，
        // 客户端随后按退避再来问。
        throw new Error("The API server is not ready");
      }

      const url = new URL(pathname, origin);

      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

      return url.href;
    });
  };

  registerSocketUrl(IPC_CHANNELS.CHANNEL_URL, "/api/ws");
  registerSocketUrl(IPC_CHANNELS.TERMINAL_URL, "/api/terminal");

  // The renderer holds its own Access Token; that is why this bridge exists at
  // all — a fresh install would otherwise have no way to get the first one.
  ipcMain.handle(IPC_CHANNELS.ACCESS_TOKEN, async (event) => {
    const frame = event.senderFrame;

    if (
      frame === null ||
      frame !== event.sender.mainFrame ||
      !isTrustedDocument(frame.url)
    ) {
      throw new Error("Rejected token request from an untrusted renderer");
    }

    // The window shows before the server starts, so the renderer usually asks
    // while this run has minted nothing yet. Waiting is the difference between
    // signing in and showing the sign-in wall on a first launch.
    return await resolveRendererToken({
      accessToken: () => server.accessToken,
      rememberToken: rememberShellToken,
      storedToken: readShellToken,
      waitForServer: waitForOrigin,
    });
  });
};

/**
 * 运行时切换 API server。现在还没有设置界面，但先把入口留好：渲染端调用
 * `aifyDesktop.useServer(origin)` 就会停掉内置子进程、把转发目标换成外部
 * server，并重载文档。
 */
const installServerSelectionIpc = (): void => {
  ipcMain.handle(IPC_CHANNELS.USE_SERVER, async (event, origin: unknown) => {
    const frame = event.senderFrame;
    if (
      frame === null ||
      frame !== event.sender.mainFrame ||
      !isTrustedDocument(frame.url)
    ) {
      throw new Error("Rejected API server switch from an untrusted renderer");
    }
    if (typeof origin !== "string" || origin === "") {
      throw new Error("API server origin must be a non-empty string");
    }

    // 运行期切换只接受回环地址：远程 server 必须在启动前通过
    // `AIFY_API_ORIGIN` + `AIFY_API_TOKEN` 配置，否则一个被注入的渲染端脚本
    // 就能把本机令牌发到任意主机。
    const normalized = normalizeServerOrigin(origin);
    if (!isLoopbackOrigin(normalized)) {
      throw new Error(
        "Only loopback API servers can be selected at runtime; set AIFY_API_ORIGIN and AIFY_API_TOKEN instead"
      );
    }

    const next = await server.attach(normalized);

    // 用发起请求的窗口重载；`onElectronReady` 里捕获的 mainWindow 在
    // macOS 关闭再 activate 之后可能已经销毁。
    BrowserWindow.fromWebContents(event.sender)?.reload();

    return next;
  });
};

const installShellOpenPathIpc = (): void => {
  ipcMain.handle(
    IPC_CHANNELS.OPEN_PATH,
    async (event, targetPath: unknown): Promise<string> => {
      const frame = event.senderFrame;
      if (
        frame === null ||
        frame !== event.sender.mainFrame ||
        !isTrustedDocument(frame.url)
      ) {
        throw new Error("Rejected openPath request from an untrusted renderer");
      }
      if (
        typeof targetPath !== "string" ||
        targetPath.trim() === "" ||
        !path.isAbsolute(targetPath)
      ) {
        throw new Error("openPath target must be a non-empty absolute path");
      }

      return await shell.openPath(targetPath);
    }
  );
};

const installShellOpenExternalIpc = (): void => {
  ipcMain.handle(
    IPC_CHANNELS.OPEN_EXTERNAL,
    async (event, targetUrl: unknown): Promise<void> => {
      assertTrustedFrame(event, "openExternal request");
      if (typeof targetUrl !== "string" || targetUrl.trim() === "") {
        throw new Error("openExternal target must be a non-empty HTTP(S) URL");
      }

      let parsed: URL;
      try {
        parsed = new URL(targetUrl);
      } catch {
        throw new Error("openExternal target is not a valid URL");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("openExternal target must use http or https");
      }

      await shell.openExternal(parsed.href);
    }
  );
};

const isActiveServerLocal = (): boolean => {
  const activeOrigin = server.origin ?? process.env.AIFY_API_ORIGIN?.trim();
  if (!activeOrigin) {
    return true;
  }
  try {
    return isLoopbackOrigin(normalizeServerOrigin(activeOrigin));
  } catch {
    return false;
  }
};

const registerExternalOpenIpc = (): void => {
  const adapter =
    process.platform === "darwin"
      ? createMacOsPlatformAdapter({
          app,
          shell,
          log: (message, error) => {
            logger.warn(message, error);
          },
        })
      : createFallbackPlatformAdapter(shell);

  const service = new ExternalOpenService({
    adapter,
    isLocalServer: isActiveServerLocal,
  });

  installExternalOpenIpc({
    ipcMain,
    assertTrustedFrame,
    service,
  });
};

const onElectronReady = async () => {
  // 启动过程中用户已经退出（例如 Cmd+Q）：不要再起 server，否则 before-quit
  // 的 stop() 已经跑完，这个晚到的子进程会变成孤儿。
  if (isQuitting) {
    return;
  }

  const readyStartedAt = Date.now();

  setupBundledRipgrep();
  setupMacDockIcon();

  // Windows 的 toast 通知要一个应用身份；不设的话开发期什么都弹不出来。
  // 打包后这个值应当与安装器写进快捷方式的 AUMID 一致。
  if (process.platform === "win32") {
    app.setAppUserModelId(
      process.env.AIFY_APP_USER_MODEL_ID ?? "com.electron.desktop"
    );
  }

  // 默认模式下渲染端经主进程转发，内置 server 不需要固定端口：用 0 让系统
  // 分配，避免和 `dev:server`、另一个实例或占端口的进程冲突。显式设置了
  // `AIFY_API_PORT`，或者关掉协议走 Vite 代理时，才需要固定端口。
  const configuredOrigin = process.env.AIFY_API_ORIGIN?.trim();
  const mode = process.env.AIFY_SERVER_MODE ?? "auto";
  const mayStartOwned =
    mode === "owned" ||
    (mode === "auto" &&
      (configuredOrigin === undefined || configuredOrigin === ""));

  let ownedPort: number | undefined;
  let ephemeralWhenLoopback = false;

  if (mayStartOwned) {
    const endpoint = resolveApiEndpoint();

    if (!useProtocol && endpoint.port === 0) {
      throw new Error(
        "AIFY_APP_PROTOCOL=0 needs a fixed AIFY_API_PORT (or AIFY_API_ORIGIN) so the Vite proxy can reach the API"
      );
    }

    if (endpoint.portExplicit || !useProtocol) {
      ownedPort = endpoint.port;
    } else {
      // Leave `AIFY_API_PORT` unset so `network-access.json` can lock a fixed
      // LAN port when LAN access is enabled, while still using an ephemeral
      // port when running in default loopback-only stealth mode.
      ephemeralWhenLoopback = true;
    }
  }

  // 窗口先出来，server 在后台继续启动。协议 handler 在 origin 还是
  // undefined 时会等这个 promise，而不是让首屏请求直接吃 503。
  const waitForOrigin = async (): Promise<string | undefined> => {
    try {
      await start;
    } catch {
      // 启动失败由 onElectronReady 的调用方弹窗；这里只负责把请求落成 503。
    }

    return server.origin;
  };

  if (useProtocol) {
    const devServerUrl = isDev ? rendererDevUrl() : undefined;
    if (isDev && devServerUrl === undefined) {
      throw new Error(
        "aify-app:// needs a dev server: start through electron-forge start or set AIFY_WEB_DEV_URL."
      );
    }

    protocol.handle(
      APP_SCHEME,
      createAppProtocolHandler({
        api: {
          origin: () => server.origin,
          waitForOrigin,
        },
        devServerUrl,
        webRoot: isDev ? undefined : rendererRoot(),
      })
    );
  }

  protocol.handle(SANDBOX_SCHEME, createSandboxProtocolHandler());

  const start = server.start({
    cwd: app.isPackaged
      ? app.getPath("userData")
      : path.resolve(app.getAppPath(), "../.."),
    // oxlint-disable-next-line unicorn/prefer-module
    entry: path.join(__dirname, "server-entry.cjs"),
    env: {
      ...serverEnvironment(),
      ...(ephemeralWhenLoopback ? { [EPHEMERAL_WHEN_LOOPBACK_ENV]: "1" } : {}),
    },
    ...(ownedPort === undefined ? {} : { port: ownedPort }),
  });
  // 启动失败由下面的 await 处理；这里先挂一个 handler，避免窗口先显示时
  // 这段等待期产生 unhandled rejection。
  void start.catch((error: unknown) => {
    logger.debug("API server did not start before the window opened", error);
  });

  // 扩展安装不能挡住窗口：首次安装 React DevTools 需要下载，可能要几秒。
  // 窗口先出来，DevTools 等安装完成后再打开。
  const extensionsReady = isDev ? installExtensions() : Promise.resolve();

  // 先建窗口再注册 IPC：ipc handler 的模块求值依赖 ipcContext.mainWindow。
  const mainWindow = buildWindow();
  await setupIpcServer();
  installServerSelectionIpc();
  installShellOpenPathIpc();
  installShellOpenExternalIpc();
  registerExternalOpenIpc();
  installChannelIpc(waitForOrigin);

  // Register update IPC before loading the window so a fast renderer never races it.
  updater = new DesktopUpdateManager({
    userDataDir: app.getPath("userData"),
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    autoUpdater:
      process.platform === "darwin" && app.isPackaged ? autoUpdater : undefined,
    onStateChange: publishUpdateSnapshot,
    prepareQuitAndInstall: async () => {
      // Mark quitting before Squirrel.Mac emits before-quit so quit is not prevented.
      isQuitting = true;
      await stopBackgroundServices();
    },
    log: (message) => {
      logger.warn(message);
    },
  });
  await updater.init();
  installUpdateIpc(updater);
  lastTrayUpdateKey = trayUpdateKey(updater.getSnapshot());

  showWindow(mainWindow);

  // 托盘是「壳开着就算在线」的落点：没有它，Windows 和 Linux 上关窗就等于退出。
  // 菜单文案先按系统语言出，渲染端加载完会推准的那一份。
  setDesktopLanguage(resolveDesktopLanguage(app.getLocale()));
  installLanguageIpc();

  tray = createTray({
    ...currentTrayActions(),
    iconPath: iconPath("tray.png"),
    log: (message) => {
      logger.warn(message);
    },
  });
  updater.startPeriodicChecks();

  // 发件箱的通知从主进程弹：窗口关掉了渲染进程就不在了，而通知恰好要在那时出现。
  notifier = new OutboxConnection({
    log: (message) => {
      logger.info(message);
    },
    onOpenSession: openSession,
    origin: () => server.origin,
    token: () => {
      // A token this run minted is the one the server accepted: on a first run it
      // is the only one, and on a recovery run it replaces a refused token that
      // the file still carried.
      const minted = server.accessToken;

      if (minted !== undefined) {
        rememberShellToken(minted);

        return minted;
      }

      return readShellToken();
    },
  });
  notifier.start();

  logger.info(`[startup] window shown in ${Date.now() - readyStartedAt}ms`);

  if (isDev && process.env.AIFY_OPEN_DEVTOOLS !== "0") {
    void extensionsReady.finally(() => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.openDevTools();
      }
    });
  }

  const origin = await start;
  logger.info(
    `API server: ${origin} (ready in ${Date.now() - readyStartedAt}ms)`
  );
};

/** 第二个实例启动时，把已有窗口拉到前台，而不是再起一套 server。 */
const focusExistingWindow = (): void => {
  const [existing] = BrowserWindow.getAllWindows();

  if (existing !== undefined) {
    focusWindow(existing);
  }
};

/**
 * 单实例锁：两个 App 实例同时运行会争抢默认端口和同一个 SQLite 库，而且
 * 先退出的一方会把它“拥有”的 server 一起带走，另一个实例随后就只剩 503。
 */
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  // 必须在 app ready 之前注册，否则 Chromium 不会把 aify-app:// 当作标准源。
  registerAppScheme();

  app.on("second-instance", focusExistingWindow);
  installWindowPoliciesForApp(app, {
    isTrustedDocument,
    openExternal: (target) => {
      void shell.openExternal(target);
    },
    onBlockedNavigation: (target) => {
      logger.warn(`Blocked navigation to ${target}`);
    },
    statusChannel: IPC_CHANNELS.SERVER_STATUS,
    currentServerStatus: () => currentServerStatus,
    onLoadFailure: ({ code, description, target }) => {
      logger.warn(`Failed to load ${target}: ${String(code)} ${description}`);
    },
  });

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  void app.whenReady().then(async () => {
    try {
      await onElectronReady();
    } catch (error) {
      // 没有窗口时 console 没人看得见：迁移失败之类的启动错误必须弹出来，
      // 否则用户只会看到图标一闪。退出过程中的中断不算启动失败。
      logger.error("Error during app initialization", error);
      if (!isQuitting) {
        publishServerStatus({
          message: error instanceof Error ? error.message : String(error),
          state: "unavailable",
        });
        dialog.showErrorBox(
          "Aify Zero failed to start",
          error instanceof Error ? error.message : String(error)
        );
      }
      app.quit();
    }
  });

  // 关窗只隐藏窗口，应用留在托盘里；只有托盘还没建起来时才按老规矩退出。
  app.on("window-all-closed", () => {
    if (tray === undefined && process.platform !== "darwin") {
      app.quit();
    }
  });

  // 只有自启的内置 server 会被停掉；attach 到外部 server 时这里不碰它。
  // 退出必须等子进程收尾：否则端口、SQLite 句柄和迁移都可能被半途砍掉。
  app.on("browser-window-created", (_event, window) => {
    window.webContents.on("did-finish-load", () => {
      if (updater !== undefined && !window.isDestroyed()) {
        window.webContents.send(
          IPC_CHANNELS.UPDATE_STATE,
          updater.getSnapshot()
        );
      }
    });
  });

  app.on("before-quit", (event) => {
    if (isQuitting) {
      return;
    }

    isQuitting = true;
    event.preventDefault();

    void stopBackgroundServices().finally(() => {
      app.quit();
    });
  });

  // macOS 上点 dock 图标走这里。窗口通常还在，只是被关进了托盘——关窗不再销毁
  // 窗口，所以这里不能按「没有窗口才新建」判断，那会让 dock 点了没反应。
  app.on("activate", () => {
    showExistingWindow();
  });
}
