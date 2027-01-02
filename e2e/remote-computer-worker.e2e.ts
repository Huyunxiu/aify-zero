/**
 * Multi-process Remote Computer Worker end-to-end journey (AIFY0-335).
 *
 * Launches a real Brain stack plus a separate standalone `worker.mjs` OS process
 * pointing at an independent Git repository directory, then proves:
 * 1. Pairing via Settings -> Computers brings the Remote Computer online with OS/shells/tiers.
 * 2. Creating a remote Project and running a Session executes read/grep/edit/shell on the
 *    remote workspace (leaving the local workspace untouched).
 * 3. Files View, Changes View, and Terminal View operate against that remote workspace.
 * 4. Revoking/stopping the Worker fails subsequent Session runs closed with an offline error
 *    and never executes on Local Computer.
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import type { Page, Response } from "@playwright/test";
import {
  decodeWorkerFrame,
  encodeWorkerFrame,
  FRAME_RPC_REQ,
  FRAME_RPC_RES,
  WORKER_PROTOCOL_VERSION,
  WORKER_WS_CLOSE_VERSION_MISMATCH,
} from "@workspace/worker";
import NodeWebSocket from "ws";
import type { RawData } from "ws";

import { startStack, waitFor } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKER_BUNDLE = path.join(REPO_ROOT, "packages/worker/dist/worker.mjs");
const COMPOSER_NAME = "What would you like to know?";
const REMOTE_COMPUTER_NAME = "Remote Lab Box";
const REMOTE_PROJECT_NAME = "Remote Worker Project";

function createRemoteGitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "aify-e2e-remote-repo-"));
  writeFileSync(
    path.join(dir, "remote-notes.md"),
    "# Remote Notes\n\nREMOTE_NEEDLE\nremote second line\n",
    "utf-8"
  );
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "e2e@aify.local"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Aify E2E"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init remote repo"], {
    cwd: dir,
    stdio: "ignore",
  });
  return dir;
}

async function pairComputerViaWizard(
  page: Page,
  name: string
): Promise<string> {
  await page
    .getByRole("button", { name: "Pair Computer", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Computer name" }).fill(name);
  await page
    .getByRole("button", { name: "Generate Pairing Code", exact: true })
    .click();
  const codeElement = page.locator("code", { hasText: /^aify-pair-/u });
  await expect(codeElement).toBeVisible();
  const codeText = await codeElement.textContent();
  const code = codeText?.trim() ?? "";
  expect(code).toMatch(/^aify-pair-/u);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(codeElement).toBeHidden();
  return code;
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<undefined>();
  let settled = false;
  const done = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    resolve(undefined);
  };
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore already-exited child.
    }
    done();
  }, 3000);
  child.once("exit", done);
  child.kill("SIGTERM");
  await promise;
}

test("Multi-process remote Worker: pair -> remote Project -> tools + Files/Changes/Terminal -> offline fail-closed", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let workerChild: ChildProcess | undefined;
  let remoteRepoDir: string | undefined;
  let workerConfigDir: string | undefined;
  let failed = false;

  try {
    expect(existsSync(WORKER_BUNDLE)).toBe(true);
    remoteRepoDir = createRemoteGitRepo();
    workerConfigDir = mkdtempSync(path.join(tmpdir(), "aify-e2e-worker-cfg-"));
    stack = await startStack({ scenario: "remote-worker-journey" });

    // 1. Open app and navigate to Settings -> Computers.
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Computers", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Computers", exact: true })
    ).toBeVisible();
    await expect(page.getByText("Local Computer").first()).toBeVisible();

    // 2. Mint a Pairing Code through the Pairing Wizard UI.
    await page
      .getByRole("button", { name: "Pair Computer", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Computer name" })
      .fill(REMOTE_COMPUTER_NAME);
    await page
      .getByRole("button", { name: "Generate Pairing Code", exact: true })
      .click();

    const codeElement = page.locator("code", { hasText: /^aify-pair-/u });
    await expect(codeElement).toBeVisible();
    const rawCodeText = await codeElement.textContent();
    const pairingCode = rawCodeText?.trim() ?? "";
    expect(pairingCode).toMatch(/^aify-pair-/u);

    // 3. Launch a separate standalone OS process running the compiled pure-Worker bundle.
    const workerLogs: string[] = [];
    workerChild = spawn(
      process.execPath,
      [
        WORKER_BUNDLE,
        "worker",
        "join",
        stack.apiUrl,
        pairingCode,
        "--name",
        REMOTE_COMPUTER_NAME,
        "--config-dir",
        workerConfigDir,
      ],
      {
        cwd: remoteRepoDir,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    workerChild.stdout?.on("data", (chunk: Buffer) => {
      workerLogs.push(chunk.toString("utf-8"));
    });
    workerChild.stderr?.on("data", (chunk: Buffer) => {
      workerLogs.push(chunk.toString("utf-8"));
    });

    await waitFor(
      () =>
        workerLogs.join("").includes("[worker] connected to")
          ? true
          : undefined,
      `standalone worker connection (${workerLogs.join("")})`,
      15_000
    );

    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page
      .getByRole("button", { name: "Refresh computers", exact: true })
      .click();

    const remoteRow = page.getByRole("button", {
      name: new RegExp(REMOTE_COMPUTER_NAME, "u"),
    });
    await expect(remoteRow).toBeVisible();
    await expect(remoteRow).toContainText("Online");
    await expect(remoteRow).toContainText("direct");

    // Leave Settings back to the main app.
    await page
      .getByRole("button", { name: "Back to app", exact: true })
      .click();

    // 4. Create a remote Project bound to the Remote Computer.
    await openSidebarSection(page, "Projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(REMOTE_PROJECT_NAME);
    await page.locator("#project-computer").click();
    await page
      .getByRole("option", { name: REMOTE_COMPUTER_NAME, exact: true })
      .click();
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(remoteRepoDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(REMOTE_PROJECT_NAME)).toBeVisible();

    // 5. Start a Session in the remote Project and run tools across the remote Worker.
    await page.getByText(REMOTE_PROJECT_NAME).first().hover();
    await page
      .getByRole("button", { name: "New session in this project" })
      .click();

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Inspect, search, edit, and run shell on remote");
    await page.getByRole("button", { name: "Send" }).click();

    // `read-file`, `grep`, and `edit-file` execute automatically under Edit policy;
    // approve the remote `bash` command when the approval card appears.
    const allowOnce = page.getByRole("button", {
      name: "Allow once",
      exact: true,
    });
    await expect(allowOnce).toBeVisible();
    await allowOnce.click();

    await expect(
      page.getByText("Remote worker verified all tools.")
    ).toBeVisible();

    // Verify remote workspace disk changed and local workspace was untouched.
    const editedRemote = readFileSync(
      path.join(remoteRepoDir, "remote-notes.md"),
      "utf-8"
    );
    expect(editedRemote).toContain("remote second line edited");
    const recordedCwd = readFileSync(
      path.join(remoteRepoDir, "worker-cwd.txt"),
      "utf-8"
    ).trim();
    expect(realpathSync(recordedCwd)).toBe(realpathSync(remoteRepoDir));
    expect(existsSync(path.join(stack.projectDir, "worker-cwd.txt"))).toBe(
      false
    );

    // 6. Verify Files View against the remote workspace.
    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Files", exact: true }).click();
    const filesPanel = page.getByRole("tabpanel", {
      name: new RegExp(path.basename(remoteRepoDir), "u"),
    });
    await expect(
      filesPanel.getByRole("treeitem", { name: "remote-notes.md" })
    ).toBeVisible();
    await expect(
      filesPanel.getByRole("treeitem", { name: "worker-cwd.txt" })
    ).toBeVisible();

    // 7. Verify Changes View against the remote workspace.
    await page.getByRole("button", { name: "Add a tab", exact: true }).click();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const changesPanel = page.getByRole("tabpanel", { name: /Changes/u });
    const changedNotesItem = changesPanel.getByRole("treeitem", {
      name: /remote-notes\.md/u,
    });
    await expect(changedNotesItem).toBeVisible();
    await changedNotesItem.click();
    await expect(changesPanel).toContainText("remote second line edited");

    // 8. Verify Terminal View opens an interactive PTY on the remote workspace.
    const terminalReadyPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for remote terminal ready")),
        15_000
      );
      page.on("websocket", (ws) => {
        if (!ws.url().includes("/api/terminal")) {
          return;
        }
        ws.on("framereceived", (frame) => {
          if (typeof frame.payload === "string") {
            try {
              const parsed = JSON.parse(frame.payload) as {
                type?: string;
                cwd?: string;
              };
              if (parsed.type === "ready" && typeof parsed.cwd === "string") {
                clearTimeout(timer);
                resolve(parsed.cwd);
              }
            } catch {
              // Ignore non-JSON frames.
            }
          }
        });
      });
    });

    await page.getByRole("button", { name: "Add a tab", exact: true }).click();
    await page.getByRole("button", { name: "Terminal", exact: true }).click();
    const terminalCwd = await terminalReadyPromise;
    expect(realpathSync(terminalCwd)).toBe(realpathSync(remoteRepoDir));

    // 9. Stop the remote Worker and verify starting a new run fails closed with offline error.
    await stopChild(workerChild);
    workerChild = undefined;

    const remoteComputerId = await waitFor(async () => {
      const res = await fetch(`${stack!.apiUrl}/api/rpc/computer/list`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${stack!.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ json: {} }),
      });
      const body = (await res.json()) as {
        json?: { computers?: { id: string; name: string; status: string }[] };
      };
      const target = body.json?.computers?.find(
        (c) => c.name === REMOTE_COMPUTER_NAME
      );
      return target?.status === "offline" ? target.id : undefined;
    }, "remote computer marked offline");

    // Follow-up in the existing remote Session fails closed with a visible offline error.
    await composer.click();
    await page.keyboard.type("Should fail closed while offline");
    await page.getByRole("button", { name: "Send" }).click();

    await expect(
      page.getByText("The target Computer is not online.").first()
    ).toBeVisible();
    await expect(page.getByText("Offline check should not run.")).toHaveCount(
      0
    );

    // Starting a brand-new Session targeting the offline Computer also fails closed at the API edge (409).
    const newSessionOffline = await fetch(
      `${stack.apiUrl}/api/rpc/session/createSession`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${stack.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          json: {
            sessionId: "e2e-offline-computer-check",
            computerId: remoteComputerId,
            model: { providerId: "fake", modelId: "fake-fast" },
            turns: [
              {
                id: "turn-offline-check",
                type: "user",
                createdAt: Date.now(),
                status: "done",
                content: [
                  {
                    id: "step-offline-check",
                    type: "user",
                    createdAt: Date.now(),
                    status: "done",
                    content: [
                      {
                        type: "text",
                        text: "Do not fall back to local",
                        createdAt: Date.now(),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      }
    );
    expect(newSessionOffline.status).toBe(409);
    const offlineBody = (await newSessionOffline.json()) as {
      json?: { code?: string };
    };
    expect(offlineBody.json?.code).toBe("COMPUTER_UNAVAILABLE");

    // 10. Deleting the idle offline Remote Computer returns to Local Computer
    // without a detail refetch of the deleted id.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Computers", exact: true }).click();
    await remoteRow.click();

    const failedDetailResponses: number[] = [];
    const onDetailResponse = (response: Response) => {
      if (
        response.url().includes("/api/rpc/computer/get") &&
        response.status() === 404
      ) {
        failedDetailResponses.push(response.status());
      }
    };
    page.on("response", onDetailResponse);
    await page
      .getByRole("button", { name: "Delete Computer", exact: true })
      .click();
    const localDetailAfterDelete = page.waitForResponse(
      (response) =>
        response.url().includes("/api/rpc/computer/get") &&
        response.status() === 200 &&
        (response.request().postData() ?? "").includes('"local"')
    );
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete Computer", exact: true })
      .click();
    await expect(page.getByText("Computer deleted.")).toBeVisible();
    await localDetailAfterDelete;
    await expect(remoteRow).toHaveCount(0);
    await expect(
      page.getByText("The requested Computer was not found.")
    ).toHaveCount(0);
    expect(failedDetailResponses).toStrictEqual([]);
    page.off("response", onDetailResponse);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stopChild(workerChild);
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
    if (!failed) {
      if (remoteRepoDir !== undefined) {
        rmSync(remoteRepoDir, { recursive: true, force: true });
      }
      if (workerConfigDir !== undefined) {
        rmSync(workerConfigDir, { recursive: true, force: true });
      }
    }
  }
});

test("Computers settings shows version_mismatch with both protocol versions and triggers manual Worker update", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let mismatchSocket: NodeWebSocket | undefined;
  let updatableChild: ChildProcess | undefined;
  let updatableDir: string | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Computers", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Computers", exact: true })
    ).toBeVisible();

    // Pair through the public route, then answer worker.hello with a different major version.
    const mismatchCode = await pairComputerViaWizard(page, "Future Linux Box");
    const mismatchPairResponse = await fetch(
      `${stack.apiUrl}/api/worker/pair`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: mismatchCode,
          name: "Future Linux Box",
          os: "linux",
          arch: "x64",
          shells: ["bash"],
          supportedIsolationTiers: ["direct"],
          protocolVersion: WORKER_PROTOCOL_VERSION,
        }),
      }
    );
    expect(mismatchPairResponse.status).toBe(200);
    const mismatchPaired = (await mismatchPairResponse.json()) as {
      token: string;
    };
    const socket = new NodeWebSocket(
      `${stack.apiUrl.replace("http", "ws")}/api/worker-ws`,
      ["bearer", mismatchPaired.token]
    );
    mismatchSocket = socket;
    const closeCode = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for version mismatch close"));
      }, 15_000);
      socket.on("message", (data: RawData) => {
        const buffer = Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer);
        let decoded: ReturnType<typeof decodeWorkerFrame>;
        try {
          decoded = decodeWorkerFrame(new Uint8Array(buffer));
        } catch {
          return;
        }
        if (
          decoded.type !== FRAME_RPC_REQ ||
          decoded.header.method !== "worker.hello"
        ) {
          return;
        }
        socket.send(
          encodeWorkerFrame(FRAME_RPC_RES, {
            id: decoded.header.id,
            ok: true,
            result: {
              protocolVersion: WORKER_PROTOCOL_VERSION + 1,
              os: "linux",
              arch: "x64",
              hostname: "future-linux-box",
              shells: ["bash"],
              supportedIsolationTiers: ["direct"],
              capabilities: ["exec-resume"],
              workerVersion: "9.9.9",
            },
          })
        );
      });
      socket.once("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    expect(closeCode).toBe(WORKER_WS_CLOSE_VERSION_MISMATCH);

    await page.getByRole("button", { name: "Refresh computers" }).click();
    const mismatchRow = page.getByRole("button", {
      name: /Future Linux Box/u,
    });
    await expect(mismatchRow).toBeVisible();
    await expect(mismatchRow).toContainText("Version mismatch");
    await expect(mismatchRow).toContainText(
      `Worker v${String(WORKER_PROTOCOL_VERSION + 1)} / Brain v${String(WORKER_PROTOCOL_VERSION)}`
    );
    await expect(mismatchRow).not.toContainText("Offline");
    await mismatchRow.click();
    await expect(
      page.getByRole("heading", { name: "Future Linux Box", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Update now", exact: true })
    ).toBeDisabled();

    // Start a watchdog-managed Worker from a copied bundle with a different SHA-256.
    const updatableCode = await pairComputerViaWizard(page, "Updatable Box");
    updatableDir = mkdtempSync(path.join(tmpdir(), "aify-e2e-updatable-"));
    const oldBundlePath = path.join(updatableDir, "installed-worker.mjs");
    copyFileSync(WORKER_BUNDLE, oldBundlePath);
    appendFileSync(oldBundlePath, "\n// e2e-old-bundle\n");
    const logChunks: string[] = [];
    updatableChild = spawn(
      process.execPath,
      [
        oldBundlePath,
        "worker",
        "join",
        stack.apiUrl,
        updatableCode,
        "--name",
        "Updatable Box",
        "--config-dir",
        path.join(updatableDir, "config"),
        "--update-interval-ms",
        "0",
      ],
      {
        cwd: updatableDir,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const recordLog = (chunk: Buffer): void => {
      logChunks.push(chunk.toString("utf-8"));
    };
    updatableChild.stdout?.on("data", recordLog);
    updatableChild.stderr?.on("data", recordLog);
    const logText = (): string => logChunks.join("");

    await waitFor(
      () => (logText().includes("[worker] connected to") ? true : undefined),
      "Updatable Box worker connection",
      15_000
    );

    const listComputers = async (): Promise<
      {
        name: string;
        status: string;
        canSelfUpdate: boolean;
        updateAvailable: boolean;
        bundleSha256: string | null;
      }[]
    > => {
      const response = await fetch(`${stack!.apiUrl}/api/rpc/computer/list`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${stack!.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ json: {} }),
      });
      const body = (await response.json()) as {
        json?: {
          computers?: {
            name: string;
            status: string;
            canSelfUpdate: boolean;
            updateAvailable: boolean;
            bundleSha256: string | null;
          }[];
        };
      };
      return body.json?.computers ?? [];
    };

    await waitFor(async () => {
      const computers = await listComputers();
      const row = computers.find(
        (computer) => computer.name === "Updatable Box"
      );
      return row?.status === "online" &&
        row.canSelfUpdate &&
        row.updateAvailable
        ? row
        : undefined;
    }, "Updatable Box update available");

    const metaResponse = await fetch(
      `${stack.apiUrl}/api/worker/bundle.sha256`
    );
    const brainMeta = (await metaResponse.json()) as { sha256: string };
    const refresh = page.getByRole("button", { name: "Refresh computers" });
    await refresh.click();
    const updatableRow = page.getByRole("button", {
      name: /Updatable Box/u,
    });
    await expect(updatableRow).toContainText("Update available");
    await updatableRow.click();
    await expect(
      page.getByRole("heading", { name: "Updatable Box", exact: true })
    ).toBeVisible();
    await expect(page.getByText("Protocol & Worker")).toBeVisible();
    const updateNow = page.getByRole("button", {
      name: "Update now",
      exact: true,
    });
    await expect(updateNow).toBeEnabled();
    await updateNow.click();
    await expect(
      page.getByText(
        "Worker update triggered. Restarting onto the matching bundle."
      )
    ).toBeVisible();

    await waitFor(async () => {
      const computers = await listComputers();
      const row = computers.find(
        (computer) => computer.name === "Updatable Box"
      );
      return row?.status === "online" &&
        !row.updateAvailable &&
        row.bundleSha256 === brainMeta.sha256
        ? row
        : undefined;
    }, "Updatable Box updated onto the Brain bundle");

    expect(
      createHash("sha256").update(readFileSync(oldBundlePath)).digest("hex")
    ).toBe(brainMeta.sha256);
    expect(logText()).toContain("updated worker bundle");

    await refresh.click();
    await expect(updatableRow).not.toContainText("Update available");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    mismatchSocket?.terminate();
    await stopChild(updatableChild);
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
    if (!failed && updatableDir !== undefined) {
      rmSync(updatableDir, { recursive: true, force: true });
    }
  }
});
