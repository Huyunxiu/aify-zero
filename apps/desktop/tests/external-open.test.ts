import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { IPC_CHANNELS } from "@workspace/shared/constants";
import type { IpcMain, IpcMainInvokeEvent, NativeImage } from "electron";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { rankDiscoveredApps } from "../src/external-open/app-ranker";
import type { RawDiscoveredApp } from "../src/external-open/app-ranker";
import { installExternalOpenIpc } from "../src/external-open/ipc";
import {
  createMacOsPlatformAdapter,
  MACOS_DISCOVERY_JXA,
  MACOS_ICON_JXA,
} from "../src/external-open/macos-provider";
import type { RunExternalCommand } from "../src/external-open/macos-provider";
import {
  createFallbackPlatformAdapter,
  ExternalOpenService,
} from "../src/external-open/service";
import type {
  ExternalOpenPlatformAdapter,
  InspectedLocalPath,
} from "../src/external-open/service";
import {
  classifyExternalOpenTarget,
  isMacOsExecutableBundle,
} from "../src/external-open/type-classifier";

function createAdapter(overrides: Partial<ExternalOpenPlatformAdapter> = {}) {
  const discover = vi.fn<ExternalOpenPlatformAdapter["discover"]>(() =>
    Promise.resolve([
      {
        id: "com.microsoft.VSCode",
        name: "Visual Studio Code",
        appPath: "/Applications/Visual Studio Code.app",
        bundleId: "com.microsoft.VSCode",
        isDefault: true,
        iconDataUrl: "data:image/png;base64,AAA",
      },
    ])
  );
  const launchWithApp = vi.fn<ExternalOpenPlatformAdapter["launchWithApp"]>(
    () => Promise.resolve()
  );
  const openDefault = vi.fn<ExternalOpenPlatformAdapter["openDefault"]>(() =>
    Promise.resolve()
  );
  const showInFolder = vi.fn<ExternalOpenPlatformAdapter["showInFolder"]>();

  const adapter: ExternalOpenPlatformAdapter = {
    discover,
    launchWithApp,
    openDefault,
    showInFolder,
    ...overrides,
  };
  return { adapter, discover, launchWithApp, openDefault, showInFolder };
}

function fakeInspect(
  targetPath: string,
  overrides: Partial<InspectedLocalPath> = {}
): Promise<InspectedLocalPath> {
  return Promise.resolve({
    realPath: targetPath,
    isDirectory: false,
    hasPosixExecuteBit: false,
    ...overrides,
  });
}

describe(classifyExternalOpenTarget, () => {
  it("maps TypeScript extensions to source code UTIs instead of MPEG-2 video", () => {
    for (const filename of ["index.ts", "App.tsx", "util.mts", "cfg.cts"]) {
      const result = classifyExternalOpenTarget({ kind: "file", filename });
      expect(result).toMatchObject({
        isExecutable: false,
        isCodeOrText: true,
        skipExtensionLookup: true,
        preferenceKey: `ext:${filename.slice(filename.lastIndexOf(".")).toLowerCase()}`,
      });
      expect(result.utiCandidates).toContain("public.source-code");
      expect(result.utiCandidates).toContain("public.plain-text");
    }
  });

  it("maps extensionless developer files and text media types to shared text key", () => {
    for (const filename of ["Dockerfile", "Makefile", ".env", ".gitignore"]) {
      const result = classifyExternalOpenTarget({ kind: "file", filename });
      expect(result).toMatchObject({
        isExecutable: false,
        isCodeOrText: true,
        preferenceKey: "text",
      });
    }

    const customText = classifyExternalOpenTarget({
      kind: "file",
      filename: "notes",
      mediaType: "text/plain; charset=utf-8",
    });
    expect(customText).toMatchObject({
      isCodeOrText: true,
      preferenceKey: "text",
    });
  });

  it("classifies directories with both public.folder and public.directory", () => {
    const result = classifyExternalOpenTarget({
      kind: "directory",
      filename: "aify-zero",
    });
    expect(result).toMatchObject({
      isExecutable: false,
      utiCandidates: ["public.folder", "public.directory"],
      preferenceKey: "directory",
    });
    expect(isMacOsExecutableBundle("Demo.app")).toBeTruthy();
    expect(isMacOsExecutableBundle("acme.sh")).toBeFalsy();
  });

  it("flags executable and installer files while keeping script text discoverable for editors", () => {
    const sh = classifyExternalOpenTarget({
      kind: "file",
      filename: "deploy.sh",
    });
    expect(sh).toMatchObject({ isExecutable: true, isCodeOrText: true });
    expect(sh.utiCandidates).toContain("public.plain-text");

    expect(
      classifyExternalOpenTarget({ kind: "file", filename: "Installer.dmg" })
    ).toMatchObject({ isExecutable: true, isCodeOrText: false });
    expect(
      classifyExternalOpenTarget({ kind: "file", filename: "setup.exe" })
    ).toMatchObject({ isExecutable: true, isCodeOrText: false });
  });
});

describe(rankDiscoveredApps, () => {
  it("deduplicates by bundle ID preferring /Applications over DerivedData copies and splits overflow", () => {
    const raw: RawDiscoveredApp[] = [
      {
        id: "com.todesktop.cursor",
        name: "Cursor",
        appPath: "/Users/dev/Library/Developer/Xcode/DerivedData/Cursor.app",
        bundleId: "com.todesktop.cursor",
        isDefault: false,
      },
      {
        id: "com.todesktop.cursor",
        name: "Cursor",
        appPath: "/Applications/Cursor.app",
        bundleId: "com.todesktop.cursor",
        isDefault: false,
      },
      {
        id: "com.apple.TextEdit",
        name: "TextEdit",
        appPath: "/System/Applications/TextEdit.app",
        bundleId: "com.apple.TextEdit",
        isDefault: true,
      },
      {
        id: "com.microsoft.VSCode",
        name: "Visual Studio Code",
        appPath: "/Applications/Visual Studio Code.app",
        bundleId: "com.microsoft.VSCode",
        isDefault: false,
      },
      {
        id: "dev.zed.Zed",
        name: "Zed",
        appPath: "/Applications/Zed.app",
        bundleId: "dev.zed.Zed",
        isDefault: false,
      },
      {
        id: "com.apple.dt.Xcode",
        name: "Xcode",
        appPath: "/Applications/Xcode.app",
        bundleId: "com.apple.dt.Xcode",
        isDefault: false,
      },
      {
        id: "com.sublimetext.4",
        name: "Sublime Text",
        appPath: "/Applications/Sublime Text.app",
        bundleId: "com.sublimetext.4",
        isDefault: false,
      },
      {
        id: "com.barebones.bbedit",
        name: "BBEdit",
        appPath: "/Applications/BBEdit.app",
        bundleId: "com.barebones.bbedit",
        isDefault: false,
      },
      {
        id: "com.example.Notes",
        name: "Random Notes",
        appPath: "/Applications/Random Notes.app",
        bundleId: "com.example.Notes",
        isDefault: false,
      },
    ];

    const ranked = rankDiscoveredApps(raw, {
      kind: "file",
      isCodeOrText: true,
      primaryLimit: 6,
    });

    const cursor = ranked.find((item) => item.id === "com.todesktop.cursor");
    const primaryIds = ranked
      .filter((item) => item.category === "primary")
      .map((item) => item.id);

    expect(ranked).toHaveLength(8);
    expect(cursor?.appPath).toBe("/Applications/Cursor.app");
    expect(ranked[0]?.id).toBe("com.apple.TextEdit");
    expect(primaryIds).toStrictEqual([
      "com.apple.TextEdit",
      "com.todesktop.cursor",
      "com.microsoft.VSCode",
      "dev.zed.Zed",
      "com.sublimetext.4",
      "com.apple.dt.Xcode",
    ]);
    expect(ranked.filter((item) => item.category === "other")).toHaveLength(2);
  });

  it("drops apps in Trash or embedded .app/Contents helpers and ranks folder apps", () => {
    const ranked = rankDiscoveredApps(
      [
        {
          id: "com.example.trash",
          name: "Old App",
          appPath: "/Users/dev/.Trash/Old App.app",
          bundleId: "com.example.trash",
          isDefault: false,
        },
        {
          id: "com.example.helper",
          name: "Embedded Helper",
          appPath: "/Applications/Host.app/Contents/Helpers/Helper.app",
          bundleId: "com.example.helper",
          isDefault: false,
        },
        {
          id: "com.apple.terminal",
          name: "Terminal",
          appPath: "/System/Applications/Utilities/Terminal.app",
          bundleId: "com.apple.terminal",
          isDefault: false,
        },
        {
          id: "com.apple.finder",
          name: "Finder",
          appPath: "/System/Library/CoreServices/Finder.app",
          bundleId: "com.apple.finder",
          isDefault: false,
        },
        {
          id: "com.todesktop.cursor",
          name: "Cursor",
          appPath: "/Applications/Cursor.app",
          bundleId: "com.todesktop.cursor",
          isDefault: false,
        },
      ],
      { kind: "directory", isCodeOrText: false }
    );

    expect(ranked.map((item) => item.id)).toStrictEqual([
      "com.apple.finder",
      "com.todesktop.cursor",
      "com.apple.terminal",
    ]);
  });
});

describe(ExternalOpenService, () => {
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "aify-ext-open-"));
    await mkdir(path.join(tempRoot, "acme.sh"), { recursive: true });
    await mkdir(path.join(tempRoot, "Sample.app"), { recursive: true });
    await writeFile(path.join(tempRoot, "index.ts"), "export const x = 1;\n");
    await writeFile(path.join(tempRoot, "run.sh"), "#!/bin/sh\necho hi\n");
    await writeFile(path.join(tempRoot, "evil.command"), "#!/bin/sh\necho x\n");
    await writeFile(path.join(tempRoot, "App.dmg"), "binary");
    await writeFile(path.join(tempRoot, "exec-bin"), "#!/bin/sh\necho run\n");
    await chmod(path.join(tempRoot, "exec-bin"), 0o755);
    await symlink(
      path.join(tempRoot, "evil.command"),
      path.join(tempRoot, "readme.txt")
    );
  });

  afterAll(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("caches discovery by normalized type and expires entries after TTL", async () => {
    let clock = 1000;
    const { adapter, discover, launchWithApp } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      inspectPath: (target) => fakeInspect(target),
      cacheTtlMs: 500,
      now: () => clock,
    });

    await service.listApps({ kind: "file", filename: "a.ts" });
    await service.listApps({ kind: "file", filename: "b.ts" });
    expect(discover).toHaveBeenCalledOnce();

    clock += 600;
    await service.listApps({ kind: "file", filename: "c.ts" });
    expect(discover).toHaveBeenCalledTimes(2);

    await service.openPathWithApp({
      targetPath: "/tmp/project/a.ts",
      appId: "com.microsoft.VSCode",
    });
    expect(launchWithApp).toHaveBeenCalledWith(
      expect.objectContaining({ id: "com.microsoft.VSCode" }),
      "/tmp/project/a.ts"
    );
  });

  it("rejects unregistered app IDs and relative target paths", async () => {
    const { adapter, launchWithApp } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      inspectPath: (target) => fakeInspect(target),
    });

    await expect(
      service.openPathWithApp({
        targetPath: "/tmp/project/a.ts",
        appId: "/bin/sh",
      })
    ).rejects.toThrow(/registered/i);

    await expect(
      service.openPathWithApp({
        targetPath: "relative/a.ts",
      })
    ).rejects.toThrow(/absolute/i);

    expect(launchWithApp).not.toHaveBeenCalled();
  });

  it("allows real directories named like scripts while blocking symlinks to executables and chmod+x binaries", async () => {
    const { adapter, openDefault } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      platform: "darwin",
    });

    const realDir = await realpath(path.join(tempRoot, "acme.sh"));
    await service.openPathWithApp({
      targetPath: path.join(tempRoot, "acme.sh"),
    });
    expect(openDefault).toHaveBeenCalledWith(realDir);

    await expect(
      service.openPathWithApp({
        targetPath: path.join(tempRoot, "readme.txt"),
      })
    ).rejects.toThrow(/executable/i);

    await expect(
      service.openPathWithApp({
        targetPath: path.join(tempRoot, "exec-bin"),
      })
    ).rejects.toThrow(/executable/i);
  });

  it("blocks macOS .app bundles and binary installers even with a registered appId", async () => {
    const { adapter, launchWithApp } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      platform: "darwin",
    });

    await service.listApps({ kind: "file", filename: "index.ts" });

    await expect(
      service.openPathWithApp({
        targetPath: path.join(tempRoot, "Sample.app"),
        appId: "com.microsoft.VSCode",
      })
    ).rejects.toThrow(/blocked/i);
    await expect(
      service.openPathWithApp({
        targetPath: path.join(tempRoot, "App.dmg"),
        appId: "com.microsoft.VSCode",
      })
    ).rejects.toThrow(/blocked/i);
    expect(launchWithApp).not.toHaveBeenCalled();
  });

  it("blocks direct execution and terminal apps on script files while allowing registered editors and reveal", async () => {
    const { adapter, launchWithApp, openDefault, showInFolder } = createAdapter(
      {
        discover: vi.fn<ExternalOpenPlatformAdapter["discover"]>((classified) =>
          Promise.resolve(
            classified.kind === "directory"
              ? [
                  {
                    id: "com.apple.Terminal",
                    name: "Terminal",
                    appPath: "/System/Applications/Utilities/Terminal.app",
                    bundleId: "com.apple.Terminal",
                    isDefault: false,
                  },
                ]
              : [
                  {
                    id: "com.apple.Terminal",
                    name: "Terminal",
                    appPath: "/System/Applications/Utilities/Terminal.app",
                    bundleId: "com.apple.Terminal",
                    isDefault: false,
                  },
                  {
                    id: "com.microsoft.VSCode",
                    name: "Visual Studio Code",
                    appPath: "/Applications/Visual Studio Code.app",
                    bundleId: "com.microsoft.VSCode",
                    isDefault: false,
                  },
                ]
          )
        ),
      }
    );
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
    });

    await service.listApps({ kind: "directory", filename: "workspace" });
    const shApps = await service.listApps({ kind: "file", filename: "run.sh" });
    expect(shApps.apps.map((app) => app.id)).toStrictEqual([
      "com.microsoft.VSCode",
    ]);

    const shPath = path.join(tempRoot, "run.sh");
    await expect(
      service.openPathWithApp({
        targetPath: shPath,
        appId: "com.apple.Terminal",
      })
    ).rejects.toThrow(/terminal/i);

    await service.openPathWithApp({
      targetPath: shPath,
      appId: "com.microsoft.VSCode",
    });
    expect(launchWithApp).toHaveBeenCalledOnce();
    expect(openDefault).not.toHaveBeenCalled();

    service.showItemInFolder(shPath);
    expect(showInFolder).toHaveBeenCalledWith(shPath);
  });

  it("rejects discovery, open, and reveal when attached to a remote non-loopback server", async () => {
    const { adapter, discover, openDefault, showInFolder } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => false,
    });

    await expect(
      service.listApps({ kind: "file", filename: "README.md" })
    ).rejects.toThrow(/local/i);
    await expect(
      service.openPathWithApp({ targetPath: "/tmp/README.md" })
    ).rejects.toThrow(/local/i);
    expect(() => service.showItemInFolder("/tmp/README.md")).toThrow(/local/i);
    expect(
      discover.mock.calls.length +
        openDefault.mock.calls.length +
        showInFolder.mock.calls.length
    ).toBe(0);
  });
});

describe("platform adapters and IPC wiring", () => {
  it("macOS adapter parses JXA discovery, resolves distinct NSWorkspace icons, caches them, and launches with execFile argument arrays", async () => {
    const iconDataUrls: Record<string, string> = {
      "/Applications/Cursor.app": "data:image/png;base64,CURSOR_ICON",
      "/Applications/Zed.app": "data:image/png;base64,ZED_ICON",
    };
    const runCommand = vi.fn<RunExternalCommand>((file, args) => {
      if (file === "/usr/bin/osascript") {
        if (args.includes(MACOS_ICON_JXA)) {
          return Promise.resolve({ stdout: JSON.stringify(iconDataUrls) });
        }
        return Promise.resolve({
          stdout: JSON.stringify({
            defaultPath: "/Applications/Cursor.app",
            apps: [
              {
                appPath: "/Applications/Cursor.app",
                bundleId: "com.todesktop.cursor",
                name: "Cursor",
              },
              {
                appPath: "/Applications/Zed.app",
                bundleId: "dev.zed.Zed",
                name: "Zed",
              },
            ],
          }),
        });
      }
      return Promise.resolve({ stdout: "" });
    });
    const getFileIcon = vi.fn<() => Promise<NativeImage>>(() =>
      Promise.resolve({
        isEmpty: () => false,
        toDataURL: () => "data:image/png;base64,PLACEHOLDER",
      } as unknown as NativeImage)
    );
    const shell = {
      openPath: vi.fn<() => Promise<string>>(() => Promise.resolve("")),
      showItemInFolder: vi.fn<(p: string) => void>(),
    };

    const adapter = createMacOsPlatformAdapter({
      app: { getFileIcon },
      shell,
      runCommand,
    });

    const classified = classifyExternalOpenTarget({
      kind: "file",
      filename: "index.ts",
    });
    const first = await adapter.discover(classified);
    await adapter.discover(classified);

    expect(MACOS_DISCOVERY_JXA).toContain('NSClassFromString("UTType")');
    expect(MACOS_ICON_JXA).toContain("iconForFile");
    expect(first).toStrictEqual([
      {
        id: "com.todesktop.cursor",
        name: "Cursor",
        appPath: "/Applications/Cursor.app",
        bundleId: "com.todesktop.cursor",
        iconDataUrl: "data:image/png;base64,CURSOR_ICON",
        isDefault: true,
      },
      {
        id: "dev.zed.Zed",
        name: "Zed",
        appPath: "/Applications/Zed.app",
        bundleId: "dev.zed.Zed",
        iconDataUrl: "data:image/png;base64,ZED_ICON",
        isDefault: false,
      },
    ]);
    // Both icons come from NSWorkspace via one cached JXA call.
    const iconLookups = runCommand.mock.calls.filter(([, args]) =>
      args.includes(MACOS_ICON_JXA)
    );
    expect(iconLookups).toStrictEqual([
      [
        "/usr/bin/osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          MACOS_ICON_JXA,
          JSON.stringify(["/Applications/Cursor.app", "/Applications/Zed.app"]),
        ],
        { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
      ],
    ]);
    expect(getFileIcon).not.toHaveBeenCalled();
  });

  it("macOS adapter rejects non-PNG or oversized icon data URLs and caches the fallback", async () => {
    const validPng = "data:image/png;base64,VALID";
    const svgDataUrl = "data:image/svg+xml;base64,SVG";
    const hugePng = `data:image/png;base64,${"A".repeat(256 * 1024)}`;
    const apps = [
      {
        appPath: "/Applications/Cursor.app",
        bundleId: "com.todesktop.cursor",
        name: "Cursor",
      },
      {
        appPath: "/Applications/Evil.app",
        bundleId: "com.example.evil",
        name: "Evil",
      },
      {
        appPath: "/Applications/Huge.app",
        bundleId: "com.example.huge",
        name: "Huge",
      },
      {
        appPath: "/Applications/Empty.app",
        bundleId: "com.example.empty",
        name: "Empty",
      },
    ];
    const iconPayload = {
      "/Applications/Cursor.app": validPng,
      "/Applications/Evil.app": svgDataUrl,
      "/Applications/Huge.app": hugePng,
      "/Applications/Empty.app": svgDataUrl,
    };
    const runCommand = vi.fn<RunExternalCommand>((file, args) => {
      if (file === "/usr/bin/osascript") {
        if (args.includes(MACOS_ICON_JXA)) {
          return Promise.resolve({ stdout: JSON.stringify(iconPayload) });
        }
        return Promise.resolve({
          stdout: JSON.stringify({
            defaultPath: "/Applications/Cursor.app",
            apps,
          }),
        });
      }
      return Promise.resolve({ stdout: "" });
    });
    const getFileIcon = vi.fn<(path: string) => Promise<NativeImage>>(
      (appPath) =>
        Promise.resolve({
          isEmpty: () => appPath === "/Applications/Empty.app",
          toDataURL: () => `data:image/png;base64,FALLBACK:${appPath}`,
        } as unknown as NativeImage)
    );
    const adapter = createMacOsPlatformAdapter({
      app: { getFileIcon },
      runCommand,
      shell: {
        openPath: vi.fn<() => Promise<string>>(() => Promise.resolve("")),
        showItemInFolder: vi.fn<(p: string) => void>(),
      },
    });

    const first = await adapter.discover(
      classifyExternalOpenTarget({ kind: "file", filename: "index.ts" })
    );
    await adapter.discover(
      classifyExternalOpenTarget({ kind: "file", filename: "index.ts" })
    );

    expect({
      icons: first.map((app) => [app.name, app.iconDataUrl]),
      iconLookups: runCommand.mock.calls.filter(([, args]) =>
        args.includes(MACOS_ICON_JXA)
      ).length,
      fallbackPaths: getFileIcon.mock.calls.map(([appPath]) => appPath),
    }).toStrictEqual({
      icons: [
        ["Cursor", validPng],
        ["Evil", "data:image/png;base64,FALLBACK:/Applications/Evil.app"],
        ["Huge", "data:image/png;base64,FALLBACK:/Applications/Huge.app"],
        ["Empty", undefined],
      ],
      iconLookups: 1,
      fallbackPaths: [
        "/Applications/Evil.app",
        "/Applications/Huge.app",
        "/Applications/Empty.app",
      ],
    });
  });

  it("macOS adapter launches with execFile argument arrays separated from the target path", async () => {
    const runCommand = vi.fn<RunExternalCommand>(() =>
      Promise.resolve({ stdout: "" })
    );
    const adapter = createMacOsPlatformAdapter({
      app: {
        getFileIcon: vi.fn<() => Promise<NativeImage>>(),
      },
      runCommand,
      shell: {
        openPath: vi.fn<() => Promise<string>>(() => Promise.resolve("")),
        showItemInFolder: vi.fn<(p: string) => void>(),
      },
    });

    await adapter.launchWithApp(
      {
        id: "com.todesktop.cursor",
        name: "Cursor",
        appPath: "/Applications/Cursor.app",
        bundleId: "com.todesktop.cursor",
      },
      "/tmp/-a evil.ts"
    );
    expect(runCommand).toHaveBeenLastCalledWith(
      "/usr/bin/open",
      ["-b", "com.todesktop.cursor", "--", "/tmp/-a evil.ts"],
      { timeout: 10_000 }
    );

    await adapter.launchWithApp(
      {
        id: "dev.zed.Zed",
        name: "Zed",
        appPath: "/Applications/Zed.app",
      },
      "/tmp/readme.md"
    );
    expect(runCommand).toHaveBeenLastCalledWith(
      "/usr/bin/open",
      ["-a", "/Applications/Zed.app", "--", "/tmp/readme.md"],
      { timeout: 10_000 }
    );
  });

  it("macOS adapter falls back to Electron app.getFileIcon when JXA icon lookup fails", async () => {
    const runCommand = vi.fn<RunExternalCommand>((file, args) => {
      if (file === "/usr/bin/osascript") {
        if (args.includes(MACOS_ICON_JXA)) {
          return Promise.reject(new Error("jxa icon lookup failed"));
        }
        return Promise.resolve({
          stdout: JSON.stringify({
            defaultPath: "/Applications/Cursor.app",
            apps: [
              {
                appPath: "/Applications/Cursor.app",
                bundleId: "com.todesktop.cursor",
                name: "Cursor",
              },
            ],
          }),
        });
      }
      return Promise.resolve({ stdout: "" });
    });
    const getFileIcon = vi.fn<() => Promise<NativeImage>>(() =>
      Promise.resolve({
        isEmpty: () => false,
        toDataURL: () => "data:image/png;base64,FALLBACK",
      } as unknown as NativeImage)
    );
    const adapter = createMacOsPlatformAdapter({
      app: { getFileIcon },
      runCommand,
      shell: {
        openPath: vi.fn<() => Promise<string>>(() => Promise.resolve("")),
        showItemInFolder: vi.fn<(p: string) => void>(),
      },
    });

    const apps = await adapter.discover(
      classifyExternalOpenTarget({ kind: "file", filename: "index.ts" })
    );

    expect(apps[0]?.iconDataUrl).toBe("data:image/png;base64,FALLBACK");
    expect(getFileIcon).toHaveBeenCalledWith("/Applications/Cursor.app", {
      size: "normal",
    });
  });

  it("fallback adapter returns empty discovery, rejects app-specific launch, and surfaces shell.openPath errors", async () => {
    const shell = {
      openPath: vi.fn<(p: string) => Promise<string>>(() =>
        Promise.resolve("No application found")
      ),
      showItemInFolder: vi.fn<(p: string) => void>(),
    };
    const adapter = createFallbackPlatformAdapter(shell);

    await expect(
      adapter.discover(
        classifyExternalOpenTarget({ kind: "file", filename: "a.pdf" })
      )
    ).resolves.toStrictEqual([]);
    await expect(
      adapter.launchWithApp({ id: "x", name: "X", appPath: "/x" }, "/tmp/a.pdf")
    ).rejects.toThrow(/not supported/i);
    await expect(adapter.openDefault("/tmp/a.pdf")).rejects.toThrow(
      "No application found"
    );
    adapter.showInFolder("/tmp/a.pdf");
    expect(shell.showItemInFolder).toHaveBeenCalledWith("/tmp/a.pdf");
  });

  it("installExternalOpenIpc blocks untrusted frames and invalid payloads on all three channels", async () => {
    const handlers = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >();
    const ipcMain = {
      handle: vi.fn<IpcMain["handle"]>((channel, listener) => {
        handlers.set(channel, listener);
      }),
    };
    const { adapter } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      inspectPath: (target) => fakeInspect(target),
    });

    installExternalOpenIpc({
      ipcMain,
      assertTrustedFrame: (event, action) => {
        if (
          event.senderFrame === null ||
          event.senderFrame !== event.sender.mainFrame ||
          !event.senderFrame.url.startsWith("aify-app://app/")
        ) {
          throw new Error(`Rejected ${action} from an untrusted renderer`);
        }
      },
      service,
    });

    const sandboxEvent = {
      senderFrame: { url: "aify-sandbox://abc/proxy.html" },
      sender: { mainFrame: { url: "aify-app://app/" } },
    } as unknown as IpcMainInvokeEvent;
    const trustedMainFrame = { url: "aify-app://app/" };
    const trustedEvent = {
      senderFrame: trustedMainFrame,
      sender: { mainFrame: trustedMainFrame },
    } as unknown as IpcMainInvokeEvent;

    const listHandler = handlers.get(IPC_CHANNELS.LIST_OPEN_APPS);
    const openHandler = handlers.get(IPC_CHANNELS.OPEN_PATH_WITH_APP);
    const revealHandler = handlers.get(IPC_CHANNELS.SHOW_ITEM_IN_FOLDER);

    await expect(
      listHandler?.(sandboxEvent, { kind: "file", filename: "a.ts" })
    ).rejects.toThrow(/untrusted renderer/i);
    await expect(
      openHandler?.(sandboxEvent, { targetPath: "/tmp/a.ts" })
    ).rejects.toThrow(/untrusted renderer/i);
    expect(() => revealHandler?.(sandboxEvent, "/tmp/a.ts")).toThrow(
      /untrusted renderer/i
    );
    await expect(
      openHandler?.(trustedEvent, { targetPath: "" })
    ).rejects.toThrow(/too_small|>=1/i);
    expect(() => revealHandler?.(trustedEvent, "   ")).toThrow(
      /too_small|>=1/i
    );
  });

  it("installExternalOpenIpc forwards trusted list, openWithApp, and showItemInFolder calls", async () => {
    const handlers = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >();
    const ipcMain = {
      handle: vi.fn<IpcMain["handle"]>((channel, listener) => {
        handlers.set(channel, listener);
      }),
    };
    const { adapter, launchWithApp, showInFolder } = createAdapter();
    const service = new ExternalOpenService({
      adapter,
      isLocalServer: () => true,
      inspectPath: (target) => fakeInspect(target),
    });

    installExternalOpenIpc({
      ipcMain,
      assertTrustedFrame: () => {},
      service,
    });

    const trustedMainFrame = { url: "aify-app://app/" };
    const trustedEvent = {
      senderFrame: trustedMainFrame,
      sender: { mainFrame: trustedMainFrame },
    } as unknown as IpcMainInvokeEvent;

    const listHandler = handlers.get(IPC_CHANNELS.LIST_OPEN_APPS);
    const openHandler = handlers.get(IPC_CHANNELS.OPEN_PATH_WITH_APP);
    const revealHandler = handlers.get(IPC_CHANNELS.SHOW_ITEM_IN_FOLDER);

    await expect(
      listHandler?.(trustedEvent, { kind: "file", filename: "" })
    ).rejects.toThrow(/too_small|>=1/i);

    const listed = await listHandler?.(trustedEvent, {
      kind: "file",
      filename: "a.ts",
    });
    expect(listed).toMatchObject({ preferenceKey: "ext:.ts" });

    await openHandler?.(trustedEvent, {
      targetPath: "/tmp/a.ts",
      appId: "com.microsoft.VSCode",
    });
    expect(launchWithApp).toHaveBeenCalledWith(
      expect.objectContaining({ id: "com.microsoft.VSCode" }),
      "/tmp/a.ts"
    );

    revealHandler?.(trustedEvent, "/tmp/a.ts");
    expect(showInFolder).toHaveBeenCalledWith("/tmp/a.ts");
  });
});
