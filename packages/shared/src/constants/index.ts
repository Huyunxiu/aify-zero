// local storage
export const LOCAL_STORAGE_KEYS = {
  LANGUAGE: "lang",
  THEME: "theme",
  UI_THEME: "ui-theme",
  BACKGROUND_BLUR: "background-blur",
  BACKGROUND_IMAGE_REVISION: "background-image-revision",
  TRANSPARENCY: "transparency",
  TRANSPARENCY_LEVEL: "transparency-level",
  /** The Icon Style that the interface uses for its icons. */
  ICON_STYLE: "icon-style",
  MODEL_ID: "model-id",
  MODEL_EFFORT: "model-effort",
  /** 运行中按 Enter 的默认投递方式：steering 或 followup。 */
  COMPOSER_BUSY_MODE: "composer-busy-mode",
  /** 改动视图里差异的排布：堆叠或并排。 */
  REVIEW_DIFF_LAYOUT: "review-diff-layout",
  /** Preferred external desktop app per file extension or directory. */
  EXTERNAL_OPEN_APP_PREFS: "external-open-app-prefs",
};

// languages
export interface LanguageOption {
  key: string;
  nativeName: string;
}

export const LanguageOptions = [
  {
    key: "en-US",
    nativeName: "English",
  },
  {
    key: "zh-CN",
    nativeName: "中文",
  },
] as const satisfies LanguageOption[];

/** A language tag this project ships translations for. */
export type Language = (typeof LanguageOptions)[number]["key"];

export const SUPPORTED_LANGUAGES: Language[] = LanguageOptions.map(
  (option) => option.key
);

export const DEFAULT_LANGUAGE: Language = "en-US";

/**
 * Header the UI puts its current language on: the oRPC link writes it, the
 * server's language detector reads it. Lives here so the two cannot drift
 * apart.
 *
 * Not `accept-language`: browsers own that one — it is on the forbidden header
 * list — so it cannot carry a choice made in our own settings.
 */
export const LANGUAGE_HEADER = "x-aify-language";

// model effort
export const ModelEffort = {
  Default: "default",
  Off: "off",
  Low: "low",
  Medium: "medium",
  High: "high",
  Ultra: "ultra",
} as const;

export type ModelEffort = (typeof ModelEffort)[keyof typeof ModelEffort];

export const MODEL_EFFORT_LABELS: readonly ModelEffort[] = [
  ModelEffort.Default,
  ModelEffort.Off,
  ModelEffort.Low,
  ModelEffort.Medium,
  ModelEffort.High,
  ModelEffort.Ultra,
];

// ipc
export const IPC_CHANNELS = {
  START_IPC_CLIENT: "start-ipc-client",
  START_IPC_SERVER: "start-ipc-server",
  /** 主进程 -> 渲染端的 API server 状态推送。 */
  SERVER_STATUS: "server-status",
  /** 运行时切换 API server（停内置、改用外部 origin）。 */
  USE_SERVER: "use-server",
  /** 渲染端取应用通道的 WebSocket 地址（桌面文档源没有 ws scheme）。 */
  CHANNEL_URL: "channel-url",
  /** 渲染端取终端通道的 WebSocket 地址。 */
  TERMINAL_URL: "terminal-url",
  /** Renderer -> main: the Access Token the owned server minted on a fresh install. */
  ACCESS_TOKEN: "access-token",
  /** 主进程 -> 渲染端：用户点了通知，把界面切到那个会话。 */
  OPEN_SESSION: "open-session",
  /** 渲染端 -> 主进程：界面语言变了，原生界面跟着换。 */
  LANGUAGE: "app-language",
  /** Renderer -> main process: open a local folder or file in the OS file manager. */
  OPEN_PATH: "open-path",
  /** Renderer -> main process: list OS apps that can open a file or directory type. */
  LIST_OPEN_APPS: "list-open-apps",
  /** Renderer -> main process: open a local path with a registered OS app or default handler. */
  OPEN_PATH_WITH_APP: "open-path-with-app",
  /** Renderer -> main process: reveal a local path in Finder or the OS file manager. */
  SHOW_ITEM_IN_FOLDER: "show-item-in-folder",
  /** Renderer -> main process: open an external HTTP(S) URL in the system browser. */
  OPEN_EXTERNAL: "open-external",
  /** Main -> renderer push: current desktop update state snapshot. */
  UPDATE_STATE: "update-state",
  /** Renderer -> main: fetch the latest desktop update state snapshot. */
  UPDATE_GET_STATE: "update-get-state",
  /** Renderer -> main: check for a newer desktop release. */
  UPDATE_CHECK: "update-check",
  /** Renderer -> main: start downloading the available update archive. */
  UPDATE_DOWNLOAD: "update-download",
  /** Renderer -> main: cancel the active update archive download. */
  UPDATE_CANCEL_DOWNLOAD: "update-cancel-download",
  /** Renderer -> main: quit and install the verified update. */
  UPDATE_INSTALL: "update-install",
  /** Renderer -> main: persist desktop update mode or channel preferences. */
  UPDATE_SET_PREFERENCES: "update-set-preferences",
};

/**
 * Absolute path to a staged ripgrep binary.
 *
 * Packaging cannot put an executable inside a JS bundle or an asar archive, so
 * `apps/desktop` and `apps/server` copy the binary next to the app and point
 * this variable at it. The agent's grep/glob tools prefer this path over `rg`
 * from `PATH`, which keeps them on the shipped version everywhere.
 */
export const RIPGREP_PATH_ENV = "AIFY_RIPGREP_PATH";

export const inDevelopment = process.env.NODE_ENV === "development";

/**
 * 独立 API server 的默认监听地址与端口。`apps/server`、桌面自启的内置
 * server、桌面 attach 的默认目标和 Vite 的 `/api` 代理都从这里取，避免
 * 多处各写一个 `127.0.0.1:18086`。
 */
export const DEFAULT_API_HOST = "127.0.0.1";
export const DEFAULT_API_PORT = 18_086;

/** apps/web 的开发服务器端口；桌面反代也用同一个值。 */
export const DEFAULT_WEB_PORT = 3000;

/**
 * The web development server port variable.
 *
 * The Vite configuration and the server read the same value: the first listens on
 * it, the second builds the sign-in origin from it.
 */
export const WEB_PORT_ENV = "AIFY_WEB_PORT";

/** The page storage key of this device's Access Token. */
export const ACCESS_TOKEN_STORAGE_KEY = "aify.access-token";

/**
 * The query parameter an older sign-in link carried.
 *
 * A link carries a Sign-in Ticket in {@link SIGN_IN_TICKET_PARAM} now. A link
 * minted before that change still works: the page adopts the token and removes
 * the parameter from the address bar.
 */
export const SIGN_IN_TOKEN_PARAM = "token";

/**
 * The query parameter of a Sign-in Ticket.
 *
 * A ticket is not an Access Token: it expires in ten minutes and buys one
 * exchange. The page must not store it, which is why it has its own name.
 */
export const SIGN_IN_TICKET_PARAM = "ticket";

/**
 * The environment variable that asks the API server to mint an Access Token.
 *
 * A parent process (the desktop shell) sets it when it holds no token of its
 * own. A standalone server mints a Sign-in Ticket instead and prints it.
 */
export const MINT_ACCESS_TOKEN_ENV = "AIFY_MINT_ACCESS_TOKEN";

/**
 * The environment variable that carries the Access Token a parent process holds.
 *
 * The server mints a replacement only when this token no longer resolves: a file
 * that outlived the database, or a device the Operator revoked, leaves a shell
 * with a credential the server refuses. Passing the token is how the server
 * checks that, and it is the same trust as the `0600` file the token came from.
 */
export const SHELL_ACCESS_TOKEN_ENV = "AIFY_SHELL_ACCESS_TOKEN";

/**
 * The WebSocket subprotocol that carries an Access Token.
 *
 * A browser cannot set a header on a WebSocket upgrade, so the token travels as a
 * subprotocol: the client offers `["bearer", token]` and the server answers with
 * `bearer`. Both sides spell the scheme from this constant.
 */
export const WS_AUTH_SUBPROTOCOL = "bearer";
