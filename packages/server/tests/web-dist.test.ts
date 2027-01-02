import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Hono } from "hono";
import { afterEach, describe, expect, test } from "vitest";

import type { HonoEnv } from "../src/hono-env";
import { mountWebApp } from "../src/web-dist";

describe("built web app hosting", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("serves index.html, assets, and SPA fallback while leaving API routes untouched", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "aify-web-dist-"));
    tempDirs.push(root);
    mkdirSync(path.join(root, "assets"));
    writeFileSync(
      path.join(root, "index.html"),
      '<!doctype html><div id="root">Aify</div>',
      "utf-8"
    );
    writeFileSync(
      path.join(root, "assets", "app.js"),
      "console.log('aify');",
      "utf-8"
    );

    const app = new Hono<HonoEnv>();
    mountWebApp(app, root);

    const rootResponse = await app.request("/");
    const rootText = await rootResponse.text();
    const assetResponse = await app.request("/assets/app.js");
    const assetText = await assetResponse.text();
    const deepResponse = await app.request("/settings/computers");
    const deepText = await deepResponse.text();
    const apiResponse = await app.request("/api/unknown");

    expect({
      rootStatus: rootResponse.status,
      rootContentType: rootResponse.headers.get("content-type"),
      rootContainsApp: rootText.includes('<div id="root">Aify</div>'),
      assetStatus: assetResponse.status,
      assetText,
      deepStatus: deepResponse.status,
      deepServesIndex: deepText.includes('<div id="root">Aify</div>'),
      apiStatus: apiResponse.status,
    }).toStrictEqual({
      rootStatus: 200,
      rootContentType: "text/html; charset=utf-8",
      rootContainsApp: true,
      assetStatus: 200,
      assetText: "console.log('aify');",
      deepStatus: 200,
      deepServesIndex: true,
      apiStatus: 404,
    });
  });
});
