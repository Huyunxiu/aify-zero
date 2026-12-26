import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resolveFileViewer } from "@workspace/agent-client";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  parseCsvRows,
  parseDelimitedRows,
} from "../src/blocks/preview/csv-preview";
import { DeliverableKindIcon } from "../src/blocks/preview/deliverable-kind-icon";
import { FileViewer } from "../src/blocks/preview/file-viewer";
import "../src/i18n";

function renderPreview(element: ReactNode): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>
  );
}

describe("unified FileViewer and OS Deliverable kinds", () => {
  test("renders audio preview with native HTML5 audio controls", () => {
    const html = renderPreview(
      <FileViewer
        buildFileUrl={(rel) => `/api/deliverable/s1/r1/${rel}`}
        entryPath="briefing.mp3"
        fileCount={1}
        files={[
          {
            relativePath: "briefing.mp3",
            sha256: "a".repeat(64),
            bytes: 1200,
            mediaType: "audio/mpeg",
          },
        ]}
        kind="audio"
        mode="preview"
        title="Weekly Briefing"
        totalBytes={1200}
      />
    );

    expect(html).toContain('data-part="deliverable-audio-preview"');
    expect(html).toContain("<audio");
    expect(html).toContain("controls");
  });

  test("renders static HTML without sandboxSource inside opaque sandbox without allow-same-origin", () => {
    const html = renderPreview(
      <FileViewer
        buildFileUrl={(rel) => `/api/deliverable/s1/r1/${rel}`}
        entryPath="index.html"
        fileCount={1}
        files={[
          {
            relativePath: "index.html",
            sha256: "a".repeat(64),
            bytes: 120,
            mediaType: "text/html; charset=utf-8",
          },
        ]}
        kind="document"
        mode="preview"
        title="Static Report"
        totalBytes={120}
      />
    );

    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain('src="/api/deliverable/s1/r1/index.html"');
  });

  test("renders CSV and TSV tables using shared delimited parser", () => {
    const csv = 'name,note,count\n"Alice, A","Say ""hi""",42\nBob,ok,7';
    const tsv = "name\tscore\nAlice\t98\nBob\t84";
    expect(parseCsvRows(csv)).toStrictEqual([
      ["name", "note", "count"],
      ["Alice, A", 'Say "hi"', "42"],
      ["Bob", "ok", "7"],
    ]);
    expect(parseDelimitedRows(tsv, "\t")).toStrictEqual([
      ["name", "score"],
      ["Alice", "98"],
      ["Bob", "84"],
    ]);

    const tsvHtml = renderPreview(
      <FileViewer
        buildFileUrl={() => "/api/deliverable/s1/r1/scores.tsv"}
        entryPath="scores.tsv"
        fileCount={1}
        files={[
          {
            relativePath: "scores.tsv",
            sha256: "b".repeat(64),
            bytes: tsv.length,
            mediaType: "text/tab-separated-values; charset=utf-8",
          },
        ]}
        kind="spreadsheet"
        mode="preview"
        text={tsv}
        title="Scores"
        totalBytes={tsv.length}
      />
    );
    expect(tsvHtml).toContain("<table");
    expect(tsvHtml).toContain("Alice");
    expect(tsvHtml).toContain("98");
  });

  test("renders presentation card with download link and size", () => {
    const html = renderPreview(
      <FileViewer
        buildFileUrl={(rel, opts) =>
          `/api/deliverable/s1/r1/${rel}${opts?.download ? "?download=1" : ""}`
        }
        description="Executive deck v2"
        entryPath="deck.pptx"
        fileCount={1}
        files={[
          {
            relativePath: "deck.pptx",
            sha256: "c".repeat(64),
            bytes: 2048,
            mediaType:
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          },
        ]}
        kind="presentation"
        mode="preview"
        title="Q4 Deck"
        totalBytes={2048}
      />
    );

    expect(html).toContain("Q4 Deck");
    expect(html).toContain("PPTX");
    expect(html).toContain("2.0 KB");
    expect(html).toContain("/api/deliverable/s1/r1/deck.pptx?download=1");
  });

  test("renders multi-image gallery controls and thumbnails", () => {
    const html = renderPreview(
      <FileViewer
        buildFileUrl={(rel) => `/api/deliverable/s1/r1/${rel}`}
        entryPath="one.png"
        fileCount={2}
        files={[
          {
            relativePath: "one.png",
            sha256: "d".repeat(64),
            bytes: 100,
            mediaType: "image/png",
          },
          {
            relativePath: "two.png",
            sha256: "e".repeat(64),
            bytes: 200,
            mediaType: "image/png",
          },
        ]}
        kind="image"
        mode="preview"
        title="UI Screens"
        totalBytes={300}
      />
    );

    expect(html).toContain("1 / 2");
    expect(html).toContain('aria-label="Previous image"');
    expect(html).toContain('aria-label="Next image"');
    expect(html).toContain('aria-label="two.png"');
  });

  test("dispatches all 9 built-in viewer types and renders icons for all 9 OS kinds", () => {
    expect({
      png: resolveFileViewer({ path: "screens/home.png" }).viewer,
      mp3: resolveFileViewer({ path: "briefing.mp3" }).viewer,
      mp4: resolveFileViewer({ path: "demo.mp4" }).viewer,
      pdf: resolveFileViewer({ path: "spec.pdf" }).viewer,
      md: resolveFileViewer({ path: "README.md" }).viewer,
      csv: resolveFileViewer({ path: "data/sales.csv" }),
      tsv: resolveFileViewer({ path: "data/sales.tsv" }),
      html: resolveFileViewer({ path: "report.html" }).viewer,
      ts: resolveFileViewer({ path: "src/index.ts" }).viewer,
      pptx: resolveFileViewer({ path: "slides.pptx" }).viewer,
    }).toStrictEqual({
      png: "image",
      mp3: "audio",
      mp4: "video",
      pdf: "pdf",
      md: "markdown",
      csv: { viewer: "table", delimiter: ",", supportsSourceToggle: true },
      tsv: { viewer: "table", delimiter: "\t", supportsSourceToggle: true },
      html: "static-html",
      ts: "code",
      pptx: "file-card",
    });

    const kinds = [
      "image",
      "audio",
      "video",
      "document",
      "spreadsheet",
      "presentation",
      "code",
      "bundle",
      "file",
    ] as const;
    for (const kind of kinds) {
      expect(
        renderToStaticMarkup(<DeliverableKindIcon kind={kind} />)
      ).toContain("<svg");
    }
  });
});
