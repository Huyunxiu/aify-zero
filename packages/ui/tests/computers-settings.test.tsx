// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComputerDetail, ComputerSummary } from "@workspace/agent-client";
import type { BrainAccessSnapshot } from "@workspace/shared/brain-access";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ComputersSettings } from "../src/blocks/settings/computers-settings";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";

const mocks = vi.hoisted(() => ({
  getAccessMock: vi.fn<() => Promise<BrainAccessSnapshot>>(),
  updateAccessMock:
    vi.fn<
      (input: {
        readonly lanAccessEnabled?: boolean;
        readonly mdnsEnabled?: boolean;
        readonly customPublicOrigin?: string | null;
      }) => Promise<BrainAccessSnapshot>
    >(),
  listComputersMock:
    vi.fn<() => Promise<{ readonly computers: readonly ComputerSummary[] }>>(),
  getComputerMock:
    vi.fn<
      (input: {
        readonly computerId: string;
      }) => Promise<{ readonly computer: ComputerDetail }>
    >(),
  createPairingCodeMock: vi.fn<
    (input: { readonly name?: string }) => Promise<{
      readonly id: string;
      readonly code: string;
      readonly expiresAt: number;
      readonly brainId: string;
      readonly brainPublicKey: string;
      readonly brainOrigin: string;
      readonly installShCommand: string;
      readonly installPs1Command: string;
      readonly cliCommand: string;
      readonly deepLink: string;
      readonly endpoints: BrainAccessSnapshot["endpoints"];
    }>
  >(),
  updateComputerMock: vi.fn<() => never>(),
  revokeTokenMock: vi.fn<() => never>(),
  deleteComputerMock: vi.fn<() => never>(),
  toastSuccessMock: vi.fn<(title: string) => void>(),
  toastErrorMock: vi.fn<(title: string) => void>(),
}));

vi.mock(
  import("@workspace/ui/components/toast"),
  () =>
    ({
      toast: {
        success: mocks.toastSuccessMock,
        error: mocks.toastErrorMock,
      },
    }) as unknown as typeof ToastModule
);

vi.mock(
  import("@workspace/ui/lib/transport/orpc"),
  () =>
    ({
      client: {
        network: {
          getAccess: mocks.getAccessMock,
          updateAccess: mocks.updateAccessMock,
        },
        computer: {
          list: mocks.listComputersMock,
          get: mocks.getComputerMock,
          createPairingCode: mocks.createPairingCodeMock,
          update: mocks.updateComputerMock,
          revokeToken: mocks.revokeTokenMock,
          delete: mocks.deleteComputerMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const LOCAL_SUMMARY: ComputerSummary = {
  id: "local",
  name: "Local Computer",
  isLocal: true,
  transport: "local",
  status: "online",
  os: "darwin",
  arch: "arm64",
  shells: ["bash"],
  defaultIsolationTier: "direct",
  supportedIsolationTiers: ["direct"],
  protocolVersion: 1,
  serverProtocolVersion: 1,
  workerVersion: null,
  bundleSha256: null,
  canSelfUpdate: false,
  updateAvailable: false,
  lastSeenAt: 1_700_000_000_000,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const LOCAL_DETAIL: ComputerDetail = {
  ...LOCAL_SUMMARY,
  envKeys: [],
};

function makeAccessSnapshot(
  overrides: Partial<BrainAccessSnapshot> = {}
): BrainAccessSnapshot {
  return {
    brainId: "aify_br_uiTestBrainId000001",
    ed25519PublicKey: "ed25519-pub-demo",
    x25519PublicKey: "x25519-pub-demo",
    protocolVersion: 1,
    accessMode: "loopback_only",
    listenHost: "127.0.0.1",
    listenPort: 18_086,
    lanAccessEnabled: false,
    fixedPort: null,
    mdnsEnabled: true,
    mdnsActive: false,
    customPublicOrigin: null,
    envPublicOrigin: null,
    relays: [],
    endpoints: [
      {
        id: "lan:en0:192.168.1.42",
        kind: "lan",
        url: "http://192.168.1.42:18086",
        label: "LAN (en0)",
        priority: 10,
        reachable: false,
        unavailableReason: "loopback_only",
        source: "lan_interface",
        interfaceName: "en0",
      },
      {
        id: "loopback:127.0.0.1",
        kind: "loopback",
        url: "http://127.0.0.1:18086",
        label: "Localhost (127.0.0.1:18086)",
        priority: 100,
        reachable: true,
        source: "loopback",
      },
    ],
    recommendedEndpoint: null,
    hasExternalReachableEndpoint: false,
    ...overrides,
  };
}

function makeLanEnabledSnapshot(): BrainAccessSnapshot {
  const lanEndpoint = {
    id: "lan:en0:192.168.1.42",
    kind: "lan" as const,
    url: "http://192.168.1.42:18086",
    label: "LAN (en0)",
    priority: 10,
    reachable: true,
    source: "lan_interface" as const,
    interfaceName: "en0",
  };
  const tailnetEndpoint = {
    id: "tailnet:utun4:100.64.0.12",
    kind: "tailnet" as const,
    url: "http://100.64.0.12:18086",
    label: "Tailnet (utun4)",
    priority: 20,
    reachable: true,
    source: "tailnet_ip" as const,
    interfaceName: "utun4",
  };
  return makeAccessSnapshot({
    accessMode: "lan",
    listenHost: "0.0.0.0",
    lanAccessEnabled: true,
    fixedPort: 18_086,
    mdnsActive: true,
    endpoints: [
      lanEndpoint,
      tailnetEndpoint,
      {
        id: "loopback:127.0.0.1",
        kind: "loopback",
        url: "http://127.0.0.1:18086",
        label: "Localhost (127.0.0.1:18086)",
        priority: 100,
        reachable: true,
        source: "loopback",
      },
    ],
    recommendedEndpoint: lanEndpoint,
    hasExternalReachableEndpoint: true,
  });
}

async function settleUi(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function waitForUi(condition: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await settleUi();
    try {
      condition();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`UI condition failed: ${String(lastError)}`);
}

function setInputValue(input: HTMLInputElement, nextValue: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ComputersSettings Network Access and Pairing Dialog", () => {
  let container: HTMLDivElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let queryClient: QueryClient | undefined;
  let currentAccess: BrainAccessSnapshot;

  beforeEach(() => {
    vi.clearAllMocks();
    currentAccess = makeAccessSnapshot();

    mocks.getAccessMock.mockResolvedValue({ ...currentAccess });
    mocks.updateAccessMock.mockImplementation((input) => {
      if (input.lanAccessEnabled === true) {
        currentAccess = makeLanEnabledSnapshot();
      }
      return Promise.resolve({ ...currentAccess });
    });
    mocks.listComputersMock.mockResolvedValue({
      computers: [LOCAL_SUMMARY],
    });
    mocks.getComputerMock.mockResolvedValue({
      computer: LOCAL_DETAIL,
    });
    mocks.createPairingCodeMock.mockResolvedValue({
      id: "pair-1",
      code: "aify-pair-once-123456",
      expiresAt: Date.now() + 6e5,
      brainId: currentAccess.brainId,
      brainPublicKey: currentAccess.ed25519PublicKey,
      brainOrigin:
        currentAccess.recommendedEndpoint?.url ?? "http://127.0.0.1:18086",
      installShCommand:
        "curl -fsSL 'http://127.0.0.1:18086/api/worker/install.sh?code=aify-pair-once-123456' | sh",
      installPs1Command: "irm 'http://127.0.0.1:18086' | iex",
      cliCommand:
        "aify worker join 'http://127.0.0.1:18086' 'aify-pair-once-123456'",
      deepLink:
        "aify://pair?origin=http%3A%2F%2F127.0.0.1%3A18086&code=aify-pair-once-123456&brainId=aify_br_uiTestBrainId000001",
      endpoints: currentAccess.endpoints,
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    queryClient?.clear();
    root = undefined;
    container = undefined;
    queryClient = undefined;
  });

  test("shows honest loopback warning with one-click LAN enable and keeps unsaved Custom Public Origin across poll refetches", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient = client;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <ComputersSettings />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      const banner = container?.querySelector("output");
      if (!banner?.textContent?.includes("Enable LAN Access")) {
        throw new Error("LoopbackAccessBanner did not render.");
      }
    });

    // Type into Custom Public Origin, then simulate a 10s poll refetch returning a new snapshot reference.
    const customInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Custom public origin"]'
    );
    if (customInput === null) {
      throw new Error("Custom public origin input did not render.");
    }
    act(() => {
      setInputValue(customInput, "https://draft.example.com");
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["network_access"] });
    });
    await settleUi();
    const draftAfterRefetch = customInput.value;

    // Click one-click "Enable LAN Access" button inside the loopback banner.
    const enableButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Enable LAN Access")
    );
    if (enableButton === undefined) {
      throw new Error("Enable LAN Access button not found.");
    }
    act(() => {
      enableButton.click();
    });

    await waitForUi(() => {
      if (container?.querySelector("output") !== null) {
        throw new Error(
          "Loopback banner should disappear once LAN is enabled."
        );
      }
    });

    expect({
      draftAfterRefetch,
      updateCalls: mocks.updateAccessMock.mock.calls,
      showsLanPort: container.textContent?.includes("Port 18086") ?? false,
    }).toStrictEqual({
      draftAfterRefetch: "https://draft.example.com",
      updateCalls: [[{ lanAccessEnabled: true }]],
      showsLanPort: true,
    });
  });

  test("mints Pairing Code once and live-updates install commands and QR deep link when switching endpoints without re-minting", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient = client;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <ComputersSettings />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      const pairBtn = [...(container?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.textContent?.includes("Pair Computer")
      );
      if (pairBtn === undefined) {
        throw new Error("Pair Computer button not rendered.");
      }
    });

    const pairBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Pair Computer")
    )!;
    act(() => {
      pairBtn.click();
    });

    await waitForUi(() => {
      const genBtn = [...document.body.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Generate Pairing Code")
      );
      if (genBtn === undefined) {
        throw new Error("Generate Pairing Code button not rendered.");
      }
    });

    const genBtn = [...document.body.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Generate Pairing Code")
    )!;
    act(() => {
      genBtn.click();
    });

    await waitForUi(() => {
      const cmdInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Worker command"]'
      );
      if (!cmdInput?.value.includes("aify-pair-once-123456")) {
        throw new Error("Initial pairing command did not render.");
      }
    });

    const initialCmd = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Worker command"]'
    )!.value;

    // Click one-click "Enable LAN Access" right inside the open pairing dialog ->
    // commands live-update to the new LAN endpoint WITHOUT re-minting the Pairing Code.
    const dialogEnableLan = [
      ...document.body.querySelectorAll<HTMLButtonElement>("output button"),
    ].find((btn) => btn.textContent?.includes("Enable LAN Access"));
    if (dialogEnableLan === undefined) {
      throw new Error("Dialog Enable LAN Access button not found.");
    }
    act(() => {
      dialogEnableLan.click();
    });

    await waitForUi(() => {
      const cmdInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Worker command"]'
      );
      if (!cmdInput?.value.includes("http://192.168.1.42:18086")) {
        throw new Error("Command did not live-update to LAN origin.");
      }
    });

    const lanShCommand = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Worker command"]'
    )!.value;

    // Switch to QR Code tab -> renders SVG QR + live deep link with the same Pairing Code.
    const qrTab = [...document.body.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("QR Code")
    );
    if (qrTab === undefined) {
      throw new Error("QR Code tab not found.");
    }
    act(() => {
      qrTab.click();
    });

    await waitForUi(() => {
      const deepLinkInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Pairing deep link"]'
      );
      if (deepLinkInput === null) {
        throw new Error("Deep link input did not render.");
      }
    });

    const deepLinkValue = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Pairing deep link"]'
    )!.value;
    const qrSvg = document.body.querySelector(
      'svg[aria-label="Pairing QR code"]'
    );

    expect({
      mintCalls: mocks.createPairingCodeMock.mock.calls.length,
      initialWasLoopback: initialCmd.includes("127.0.0.1:18086"),
      updatedToLan: lanShCommand.includes("http://192.168.1.42:18086"),
      keptSameCode: lanShCommand.includes("aify-pair-once-123456"),
      deepLinkHasLan: deepLinkValue.includes(
        encodeURIComponent("http://192.168.1.42:18086")
      ),
      deepLinkHasCode: deepLinkValue.includes("aify-pair-once-123456"),
      hasQrSvg: qrSvg !== null,
    }).toStrictEqual({
      mintCalls: 1,
      initialWasLoopback: true,
      updatedToLan: true,
      keptSameCode: true,
      deepLinkHasLan: true,
      deepLinkHasCode: true,
      hasQrSvg: true,
    });
  });

  test("keeps an explicit Local endpoint selection after LAN access is already enabled", async () => {
    currentAccess = makeLanEnabledSnapshot();
    mocks.getAccessMock.mockResolvedValue({ ...currentAccess });
    mocks.createPairingCodeMock.mockResolvedValue({
      id: "pair-1",
      code: "aify-pair-once-123456",
      expiresAt: Date.now() + 6e5,
      brainId: currentAccess.brainId,
      brainPublicKey: currentAccess.ed25519PublicKey,
      brainOrigin: currentAccess.recommendedEndpoint?.url ?? "",
      installShCommand:
        "curl -fsSL 'http://127.0.0.1:18086/api/worker/install.sh?code=aify-pair-once-123456' | sh",
      installPs1Command: "irm 'http://127.0.0.1:18086' | iex",
      cliCommand:
        "aify worker join 'http://127.0.0.1:18086' 'aify-pair-once-123456'",
      deepLink:
        "aify://pair?origin=http%3A%2F%2F127.0.0.1%3A18086&code=aify-pair-once-123456&brainId=aify_br_uiTestBrainId000001",
      endpoints: currentAccess.endpoints,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient = client;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <ComputersSettings />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      const pairBtn = [...(container?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.textContent?.includes("Pair Computer")
      );
      if (pairBtn === undefined) {
        throw new Error("Pair Computer button not rendered.");
      }
    });

    act(() => {
      [...container!.querySelectorAll("button")]
        .find((btn) => btn.textContent?.includes("Pair Computer"))!
        .click();
    });

    await waitForUi(() => {
      const genBtn = [...document.body.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Generate Pairing Code")
      );
      if (genBtn === undefined) {
        throw new Error("Generate Pairing Code button not rendered.");
      }
    });

    act(() => {
      [...document.body.querySelectorAll("button")]
        .find((btn) => btn.textContent?.includes("Generate Pairing Code"))!
        .click();
    });

    await waitForUi(() => {
      const cmdInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Worker command"]'
      );
      if (!cmdInput?.value.includes("http://192.168.1.42:18086")) {
        throw new Error("Initial LAN command did not render.");
      }
    });

    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Brain address"]'
    );
    if (trigger === null) {
      throw new Error("Brain address trigger did not render.");
    }
    act(() => {
      trigger.click();
    });
    await waitForUi(() => {
      const option = [
        ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
      ].find((el) => el.textContent?.includes("[Local]"));
      if (option === undefined) {
        throw new Error("Local endpoint option did not render.");
      }
      act(() => {
        option.click();
      });
    });
    await waitForUi(() => {
      const cmdInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Worker command"]'
      );
      if (!cmdInput?.value.includes("http://127.0.0.1:18086")) {
        throw new Error("Local endpoint selection did not update the command.");
      }
    });

    // Simulate the periodic network access refetch returning a fresh snapshot.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["network_access"] });
    });
    await settleUi();

    const commandAfterRefetch = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Worker command"]'
    )?.value;
    expect({
      commandAfterRefetch,
      mintCalls: mocks.createPairingCodeMock.mock.calls.length,
    }).toStrictEqual({
      commandAfterRefetch:
        "curl -fsSL 'http://127.0.0.1:18086/api/worker/install.sh?code=aify-pair-once-123456' | sh",
      mintCalls: 1,
    });
  });

  test("handles partial and invalid custom Brain addresses without crashing and updates live once valid", async () => {
    currentAccess = makeLanEnabledSnapshot();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient = client;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <ComputersSettings />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      const pairBtn = [...(container?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.textContent?.includes("Pair Computer")
      );
      if (pairBtn === undefined) {
        throw new Error("Pair Computer button not rendered.");
      }
    });

    act(() => {
      [...container!.querySelectorAll("button")]
        .find((btn) => btn.textContent?.includes("Pair Computer"))!
        .click();
    });

    await waitForUi(() => {
      const genBtn = [...document.body.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Generate Pairing Code")
      );
      if (genBtn === undefined) {
        throw new Error("Generate Pairing Code button not rendered.");
      }
    });

    act(() => {
      [...document.body.querySelectorAll("button")]
        .find((btn) => btn.textContent?.includes("Generate Pairing Code"))!
        .click();
    });

    await waitForUi(() => {
      const trigger = document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Brain address"]'
      );
      if (trigger === null) {
        throw new Error("Brain address select trigger did not render.");
      }
    });

    // Open the endpoint selector and choose "Custom address...".
    act(() => {
      document.body
        .querySelector<HTMLButtonElement>('button[aria-label="Brain address"]')!
        .click();
    });

    await waitForUi(() => {
      const option = [
        ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
      ].find((el) => el.textContent?.includes("Custom address"));
      if (option === undefined) {
        throw new Error("Custom address option did not render.");
      }
    });

    act(() => {
      [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((el) => el.textContent?.includes("Custom address"))!
        .click();
    });

    await waitForUi(() => {
      const customOriginInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Custom Brain address"]'
      );
      if (customOriginInput === null) {
        throw new Error("Custom Brain address input did not render.");
      }
    });

    const customOriginInput = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Custom Brain address"]'
    )!;

    // First keystroke "h" must NOT crash React; instead it shows inline role="alert".
    act(() => {
      setInputValue(customOriginInput, "h");
    });

    await waitForUi(() => {
      const alert = document.body.querySelector('[role="alert"]');
      if (alert === null) {
        throw new Error("Validation alert did not render for partial URL.");
      }
    });
    const alertText =
      document.body.querySelector('[role="alert"]')?.textContent ?? "";
    const commandHiddenWhileInvalid =
      document.body.querySelector('input[aria-label="Worker command"]') ===
      null;

    // Typing a valid https:// origin clears the alert and live-updates commands without re-minting.
    act(() => {
      setInputValue(customOriginInput, "https://custom.brain.example.com/");
    });

    await waitForUi(() => {
      const cmdInput = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Worker command"]'
      );
      if (!cmdInput?.value.includes("https://custom.brain.example.com")) {
        throw new Error("Command did not live-update to custom origin.");
      }
    });

    const customCmd = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Worker command"]'
    )!.value;

    expect({
      mintCalls: mocks.createPairingCodeMock.mock.calls.length,
      alertRendered: alertText.includes("http://"),
      commandHiddenWhileInvalid,
      alertCleared: document.body.querySelector('[role="alert"]') === null,
      customCmdHasOrigin: customCmd.includes(
        "https://custom.brain.example.com"
      ),
      customCmdHasCode: customCmd.includes("aify-pair-once-123456"),
    }).toStrictEqual({
      mintCalls: 1,
      alertRendered: true,
      commandHiddenWhileInvalid: true,
      alertCleared: true,
      customCmdHasOrigin: true,
      customCmdHasCode: true,
    });
  });
});

function renderComputersWithState(
  computers: ComputerSummary[],
  selectedDetail: ComputerDetail
): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(["network_access"], makeAccessSnapshot());
  queryClient.setQueryData(["list_computers"], { computers });
  queryClient.setQueryData(["computer_detail", "local"], {
    computer: selectedDetail,
  });

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ComputersSettings />
    </QueryClientProvider>
  );
}

describe("ComputersSettings version_mismatch, manual update, and worker_disconnected UI seam", () => {
  test("displays explicit version_mismatch status with both Worker and Brain protocol versions and wires Update now button", () => {
    const mismatchComputer: ComputerDetail = {
      id: "comp-mismatch",
      isLocal: false,
      name: "Future Linux Box",
      transport: "ws",
      status: "version_mismatch",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
      protocolVersion: 2,
      serverProtocolVersion: 1,
      workerVersion: null,
      bundleSha256: null,
      canSelfUpdate: false,
      updateAvailable: false,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      envKeys: [],
    };

    const updatableComputer: ComputerDetail = {
      id: "comp-updatable",
      isLocal: false,
      name: "Studio Mac",
      transport: "ws",
      status: "online",
      os: "darwin",
      arch: "arm64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
      protocolVersion: 1,
      serverProtocolVersion: 1,
      workerVersion: "0.2.0",
      bundleSha256: "abcdef1234567890",
      canSelfUpdate: true,
      updateAvailable: true,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      envKeys: [],
    };

    const htmlMismatch = renderComputersWithState(
      [mismatchComputer, updatableComputer],
      mismatchComputer
    );
    const htmlUpdatable = renderComputersWithState(
      [updatableComputer],
      updatableComputer
    );

    const disconnectedTurnHtml = renderToStaticMarkup(
      <AssistantMessage
        sessionId="sess-1"
        turn={{
          id: "turn-disc",
          type: "assistant",
          status: "interrupted",
          interruptReason: "worker_disconnected",
          createdAt: 100,
          completedAt: 200,
          content: [],
        }}
      />
    );

    const mismatchUpdateOpenTag =
      /<button\b([^>]*)>(?:(?!<\/button>).)*Update now<\/button>/u.exec(
        htmlMismatch
      )?.[1] ?? "";
    const updatableUpdateOpenTag =
      /<button\b([^>]*)>(?:(?!<\/button>).)*Update now<\/button>/u.exec(
        htmlUpdatable
      )?.[1] ?? "";

    expect({
      showsMismatchBadge: htmlMismatch.includes("Version mismatch"),
      showsBothVersions: htmlMismatch.includes("Worker v2 / Brain v1"),
      mismatchUpdateDisabled: /\sdisabled=""/u.test(mismatchUpdateOpenTag),
      updatableUpdateEnabled:
        updatableUpdateOpenTag.length > 0 &&
        !/\sdisabled=""/u.test(updatableUpdateOpenTag),
      showsUpdateAvailable: htmlUpdatable.includes("Update available"),
      showsOnlineVersions: htmlUpdatable.includes("Worker v1 / Brain v1"),
      showsBundlePrefix: htmlUpdatable.includes("abcdef12"),
      disconnectedNotice: disconnectedTurnHtml.includes(
        "Remote Computer disconnected past the grace window; run paused."
      ),
    }).toStrictEqual({
      showsMismatchBadge: true,
      showsBothVersions: true,
      mismatchUpdateDisabled: true,
      updatableUpdateEnabled: true,
      showsUpdateAvailable: true,
      showsOnlineVersions: true,
      showsBundlePrefix: true,
      disconnectedNotice: true,
    });
  });
});
