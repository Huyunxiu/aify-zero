import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";

import type { UpdateManifest } from "@workspace/shared/desktop-update";

/** Running ephemeral loopback server used to hand a verified zip to Squirrel.Mac. */
export type LoopbackHandoff = {
  readonly feedUrl: string;
  close(): Promise<void>;
};

/** Options for starting the local Squirrel.Mac loopback handoff server. */
export type StartLoopbackHandoffOptions = {
  readonly archivePath: string;
  readonly manifest: UpdateManifest;
};

/**
 * Start a token-protected HTTP server on `127.0.0.1:0` that exposes the verified
 * local `.zip` archive and a Squirrel.Mac JSON manifest.
 */
export async function startLoopbackHandoff(
  options: StartLoopbackHandoffOptions
): Promise<LoopbackHandoff> {
  const token = randomBytes(16).toString("hex");
  const manifestRoute = `/${token}/manifest.json`;
  const archiveRoute = `/${token}/update.zip`;
  const archiveStat = await stat(options.archivePath);
  const sockets = new Set<Socket>();

  let port = 0;

  const server = http.createServer((request, response) => {
    const pathname = request.url?.split("?")[0] ?? "";

    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }

    if (pathname === manifestRoute) {
      const payload = JSON.stringify({
        url: `http://127.0.0.1:${port}${archiveRoute}`,
        name: options.manifest.name,
        notes: options.manifest.notes ?? "",
        pub_date: options.manifest.pub_date,
      });
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload, "utf-8")),
        "cache-control": "no-store",
      });
      response.end(payload);
      return;
    }

    if (pathname === archiveRoute) {
      response.writeHead(200, {
        "content-type": "application/zip",
        "content-length": String(archiveStat.size),
        "cache-control": "no-store",
      });
      createReadStream(options.archivePath).pipe(response);
      return;
    }

    response.writeHead(404).end();
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (address === null) {
    throw new Error("Failed to bind loopback update handoff server");
  }
  ({ port } = address);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    for (const socket of sockets) {
      socket.destroy();
    }

    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  };

  return {
    feedUrl: `http://127.0.0.1:${port}${manifestRoute}`,
    close,
  };
}
