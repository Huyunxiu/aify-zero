import type { ApiServerStatus } from "@workspace/shared/api-status";
import { IPC_CHANNELS } from "@workspace/shared/constants";
import type {
  ExternalAppDiscoveryResult,
  ExternalOpenQuery,
  OpenPathWithAppInput,
} from "@workspace/shared/desktop-open";
import type {
  DesktopUpdateSnapshot,
  UpdatePreferencesPatch,
} from "@workspace/shared/desktop-update";
import { contextBridge, ipcRenderer } from "electron";

// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

let lastServerStatus: ApiServerStatus | undefined;
let nextServerStatusListenerId = 0;
const serverStatusListeners = new Map<
  number,
  (status: ApiServerStatus) => void
>();

ipcRenderer.on(
  IPC_CHANNELS.SERVER_STATUS,
  (_event, status: ApiServerStatus) => {
    lastServerStatus = status;

    for (const listener of serverStatusListeners.values()) {
      listener(status);
    }
  }
);

let nextOpenSessionListenerId = 0;
const openSessionListeners = new Map<number, (sessionId: string) => void>();

// 用户点了发件箱的通知：主进程把要打开的会话送进来，界面自己决定怎么切。
ipcRenderer.on(IPC_CHANNELS.OPEN_SESSION, (_event, sessionId: string) => {
  for (const listener of openSessionListeners.values()) {
    listener(sessionId);
  }
});

let nextUpdateListenerId = 0;
const updateListeners = new Map<
  number,
  (snapshot: DesktopUpdateSnapshot) => void
>();

ipcRenderer.on(
  IPC_CHANNELS.UPDATE_STATE,
  (_event, snapshot: DesktopUpdateSnapshot) => {
    for (const listener of updateListeners.values()) {
      listener(snapshot);
    }
  }
);

// 渲染端用它判断自己是否运行在桌面壳里。只暴露非敏感的静态信息，
// 真正的原生能力仍然走下面的 message-port IPC。
contextBridge.exposeInMainWorld("aifyDesktop", {
  platform: process.platform,
  // 蓝色按钮之外的第一块“服务器”能力：把内置 server 换成外部 origin。
  // 主进程会先做 /health 检查，再停掉内置子进程并重载文档。
  useServer: (origin: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.USE_SERVER, origin) as Promise<string>,
  // 当前 server 状态 + 订阅。返回 id，渲染端用 offServerStatus 取消订阅。
  getServerStatus: (): ApiServerStatus | undefined => lastServerStatus,
  onServerStatus: (listener: (status: ApiServerStatus) => void): number => {
    nextServerStatusListenerId += 1;
    serverStatusListeners.set(nextServerStatusListenerId, listener);

    return nextServerStatusListenerId;
  },
  offServerStatus: (id: number): void => {
    serverStatusListeners.delete(id);
  },
  // 点通知之后要打开的会话。返回 id，渲染端用 offOpenSession 取消订阅。
  onOpenSession: (listener: (sessionId: string) => void): number => {
    nextOpenSessionListenerId += 1;
    openSessionListeners.set(nextOpenSessionListenerId, listener);

    return nextOpenSessionListenerId;
  },
  offOpenSession: (id: number): void => {
    openSessionListeners.delete(id);
  },
  // 界面语言变了：托盘这类原生界面跟着换。
  setLanguage: (language: string): void => {
    ipcRenderer.send(IPC_CHANNELS.LANGUAGE, language);
  },
  // The application channel's address. The desktop document origin is
  // `aify-app://`, and WebSocket has no such scheme, so the main process builds
  // the address. It carries no token: the page offers its own Access Token as a
  // subprotocol, and the main process adds no credential of its own.
  channelUrl: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHANNEL_URL) as Promise<string>,
  // The terminal channel works the same way: same origin rule, same subprotocol.
  terminalUrl: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.TERMINAL_URL) as Promise<string>,
  // A fresh install has no credential, and a shell whose stored token the server
  // refuses has a dead one: in both cases the main process hands over a token this
  // run minted, because nothing else on the machine can produce one.
  accessToken: (): Promise<string | undefined> =>
    ipcRenderer.invoke(IPC_CHANNELS.ACCESS_TOKEN) as Promise<
      string | undefined
    >,
  /** Open a local directory or file in the OS file manager; returns "" on success. */
  openPath: (targetPath: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_PATH, targetPath) as Promise<string>,
  /** List installed OS apps that can open a file or directory descriptor. */
  listOpenApps: (
    query: ExternalOpenQuery
  ): Promise<ExternalAppDiscoveryResult> =>
    ipcRenderer.invoke(
      IPC_CHANNELS.LIST_OPEN_APPS,
      query
    ) as Promise<ExternalAppDiscoveryResult>,
  /** Open a local path with a registered OS app or the system default handler. */
  openPathWithApp: (input: OpenPathWithAppInput): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_PATH_WITH_APP, input) as Promise<void>,
  /** Reveal a local file or folder in Finder or the OS file manager. */
  showItemInFolder: (targetPath: string): Promise<void> =>
    ipcRenderer.invoke(
      IPC_CHANNELS.SHOW_ITEM_IN_FOLDER,
      targetPath
    ) as Promise<void>,
  /** Open an HTTP(S) URL in the system browser. */
  openExternal: (targetUrl: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, targetUrl) as Promise<void>,
  /** Auto-updater bridge for the desktop shell. */
  updates: {
    getState: (): Promise<DesktopUpdateSnapshot> =>
      ipcRenderer.invoke(
        IPC_CHANNELS.UPDATE_GET_STATE
      ) as Promise<DesktopUpdateSnapshot>,
    onState: (listener: (snapshot: DesktopUpdateSnapshot) => void): number => {
      nextUpdateListenerId += 1;
      updateListeners.set(nextUpdateListenerId, listener);

      return nextUpdateListenerId;
    },
    offState: (id: number): void => {
      updateListeners.delete(id);
    },
    check: (): Promise<DesktopUpdateSnapshot> =>
      ipcRenderer.invoke(
        IPC_CHANNELS.UPDATE_CHECK
      ) as Promise<DesktopUpdateSnapshot>,
    download: (): Promise<DesktopUpdateSnapshot> =>
      ipcRenderer.invoke(
        IPC_CHANNELS.UPDATE_DOWNLOAD
      ) as Promise<DesktopUpdateSnapshot>,
    cancelDownload: (): Promise<DesktopUpdateSnapshot> =>
      ipcRenderer.invoke(
        IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD
      ) as Promise<DesktopUpdateSnapshot>,
    install: (): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL) as Promise<void>,
    setPreferences: (
      patch: UpdatePreferencesPatch
    ): Promise<DesktopUpdateSnapshot> =>
      ipcRenderer.invoke(
        IPC_CHANNELS.UPDATE_SET_PREFERENCES,
        patch
      ) as Promise<DesktopUpdateSnapshot>,
  },
});

window.addEventListener("message", (event) => {
  if (event.data === IPC_CHANNELS.START_IPC_CLIENT) {
    const [serverPort] = event.ports;

    ipcRenderer.postMessage(IPC_CHANNELS.START_IPC_SERVER, null, [serverPort]);
  }
});
