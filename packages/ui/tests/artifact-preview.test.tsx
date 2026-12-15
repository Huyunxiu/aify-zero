import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { ArtifactPreview } from "../src/blocks/preview/artifact-preview";
import { workspacePreviewKindOf } from "../src/blocks/preview/artifact-url";
import { parseCsvRows } from "../src/blocks/preview/csv-preview";
import "../src/i18n";

function renderPreview(element: ReactNode): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>
  );
}

describe("shared artifact previewers", () => {
  test("renders interactive HTML inside opaque sandbox without allow-same-origin", () => {
    const html = renderPreview(
      <ArtifactPreview
        buildFileUrl={(rel) => `/api/artifact/s1/r1/${rel}`}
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
        kind="html"
        mode="preview"
        title="Interactive Demo"
        totalBytes={120}
      />
    );

    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain('src="/api/artifact/s1/r1/index.html"');
  });

  test("parses CSV with quoted commas and renders table in preview mode", () => {
    const csv = 'name,note,count\n"Alice, A","Say ""hi""",42\nBob,ok,7';
    const rows = parseCsvRows(csv);
    const html = renderPreview(
      <ArtifactPreview
        buildFileUrl={() => "/api/artifact/s1/r1/data.csv"}
        entryPath="data.csv"
        fileCount={1}
        files={[
          {
            relativePath: "data.csv",
            sha256: "b".repeat(64),
            bytes: csv.length,
            mediaType: "text/csv; charset=utf-8",
          },
        ]}
        kind="csv"
        mode="preview"
        text={csv}
        title="Metrics"
        totalBytes={csv.length}
      />
    );

    expect(rows).toStrictEqual([
      ["name", "note", "count"],
      ["Alice, A", 'Say "hi"', "42"],
      ["Bob", "ok", "7"],
    ]);
    expect(html).toContain("<table");
    expect(html).toContain("Alice, A");
  });

  test("renders Office deliverable card with download link and size", () => {
    const html = renderPreview(
      <ArtifactPreview
        buildFileUrl={(rel, opts) =>
          `/api/artifact/s1/r1/${rel}${opts?.download ? "?download=1" : ""}`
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
        kind="office"
        mode="preview"
        title="Q4 Deck"
        totalBytes={2048}
      />
    );

    expect(html).toContain("Q4 Deck");
    expect(html).toContain("PPTX");
    expect(html).toContain("2.0 KB");
    expect(html).toContain("/api/artifact/s1/r1/deck.pptx?download=1");
  });

  test("renders multi-image gallery controls and thumbnails", () => {
    const html = renderPreview(
      <ArtifactPreview
        buildFileUrl={(rel) => `/api/artifact/s1/r1/${rel}`}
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
        kind="gallery"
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

  test("classifies shared workspace preview extensions cleanly", () => {
    expect({
      png: workspacePreviewKindOf("screens/home.png"),
      mp4: workspacePreviewKindOf("demo.mp4"),
      md: workspacePreviewKindOf("README.md"),
      csv: workspacePreviewKindOf("data/sales.csv"),
      pdf: workspacePreviewKindOf("spec.pdf"),
      pptx: workspacePreviewKindOf("slides.pptx"),
      ts: workspacePreviewKindOf("src/index.ts"),
    }).toStrictEqual({
      png: "image",
      mp4: "video",
      md: "markdown",
      csv: "csv",
      pdf: "pdf",
      pptx: "office",
      ts: null,
    });
  });
});
