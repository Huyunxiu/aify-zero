import { describe, expect, it } from "vitest";

import {
  DELIVERABLE_KINDS,
  formatDeliverableBytes,
  inferDeliverableKind,
  isDeliverableDigest,
  isValidDeliverableKey,
  mediaTypeOfPath,
  normalizeDeliverableKind,
  resolveFileViewer,
  singleFileDeliverableKindOf,
} from "../src";

describe("Deliverable OS categories", () => {
  it("defines exactly 9 stable OS-aligned categories", () => {
    expect(DELIVERABLE_KINDS).toStrictEqual([
      "image",
      "audio",
      "video",
      "document",
      "spreadsheet",
      "presentation",
      "code",
      "bundle",
      "file",
    ]);
  });

  it("infers every OS category from extensions and MIME types", () => {
    expect({
      png: singleFileDeliverableKindOf("photo.png"),
      mp3: singleFileDeliverableKindOf("track.mp3"),
      mp4: singleFileDeliverableKindOf("clip.mp4"),
      pdf: singleFileDeliverableKindOf("report.pdf"),
      md: singleFileDeliverableKindOf("notes.md"),
      html: singleFileDeliverableKindOf("report.html"),
      docx: singleFileDeliverableKindOf("spec.docx"),
      csv: singleFileDeliverableKindOf("sales.csv"),
      tsv: singleFileDeliverableKindOf("rows.tsv"),
      xlsx: singleFileDeliverableKindOf("model.xlsx"),
      pptx: singleFileDeliverableKindOf("deck.pptx"),
      ts: singleFileDeliverableKindOf("index.ts"),
      yaml: singleFileDeliverableKindOf("config.yaml"),
      zip: singleFileDeliverableKindOf("archive.zip"),
    }).toStrictEqual({
      png: "image",
      mp3: "audio",
      mp4: "video",
      pdf: "document",
      md: "document",
      html: "document",
      docx: "document",
      csv: "spreadsheet",
      tsv: "spreadsheet",
      xlsx: "spreadsheet",
      pptx: "presentation",
      ts: "code",
      yaml: "code",
      zip: "file",
    });
  });

  it("handles multi-image and bundle inference", () => {
    expect({
      gallery: inferDeliverableKind([
        { relativePath: "a.png", mediaType: "image/png" },
        { relativePath: "b.jpg", mediaType: "image/jpeg" },
      ]),
      htmlBundle: inferDeliverableKind(
        [
          { relativePath: "index.html", mediaType: "text/html; charset=utf-8" },
          { relativePath: "style.css", mediaType: "text/css; charset=utf-8" },
        ],
        "index.html"
      ),
      mixedBundle: inferDeliverableKind([
        { relativePath: "a.csv", mediaType: "text/csv; charset=utf-8" },
        { relativePath: "b.png", mediaType: "image/png" },
      ]),
    }).toStrictEqual({
      gallery: "image",
      htmlBundle: "document",
      mixedBundle: "bundle",
    });
  });

  it("normalizes legacy stored kinds into OS categories", () => {
    expect({
      gallery: normalizeDeliverableKind("gallery"),
      html: normalizeDeliverableKind("html"),
      markdown: normalizeDeliverableKind("markdown"),
      pdf: normalizeDeliverableKind("pdf"),
      csv: normalizeDeliverableKind("csv"),
      pptx: normalizeDeliverableKind("office", [
        { relativePath: "deck.pptx", mediaType: mediaTypeOfPath("deck.pptx") },
      ]),
      xlsx: normalizeDeliverableKind("office", [
        {
          relativePath: "budget.xlsx",
          mediaType: mediaTypeOfPath("budget.xlsx"),
        },
      ]),
      docx: normalizeDeliverableKind("office", [
        { relativePath: "memo.docx", mediaType: mediaTypeOfPath("memo.docx") },
      ]),
    }).toStrictEqual({
      gallery: "image",
      html: "document",
      markdown: "document",
      pdf: "document",
      csv: "spreadsheet",
      pptx: "presentation",
      xlsx: "spreadsheet",
      docx: "document",
    });
  });

  it("validates keys, digests, and byte formatting", () => {
    expect({
      validKey: isValidDeliverableKey("sales-report.v1"),
      traversalKey: isValidDeliverableKey("../escape"),
      validDigest: isDeliverableDigest("a".repeat(64)),
      badDigest: isDeliverableDigest("not-a-digest"),
      bytes: formatDeliverableBytes(512),
      kb: formatDeliverableBytes(2048),
    }).toStrictEqual({
      validKey: true,
      traversalKey: false,
      validDigest: true,
      badDigest: false,
      bytes: "512 B",
      kb: "2.0 KB",
    });
  });
});

describe("resolveFileViewer (Viewer Registry)", () => {
  it("dispatches all 9 built-in read-only viewers by extension and MIME type", () => {
    expect({
      image: resolveFileViewer({ path: "pic.webp" }),
      gallery: resolveFileViewer({
        path: "a.png",
        files: [
          { relativePath: "a.png", mediaType: "image/png" },
          { relativePath: "b.png", mediaType: "image/png" },
        ],
      }),
      audio: resolveFileViewer({ path: "voice.mp3" }),
      video: resolveFileViewer({ path: "demo.webm" }),
      pdf: resolveFileViewer({ path: "spec.pdf" }),
      markdown: resolveFileViewer({ path: "README.md" }),
      csv: resolveFileViewer({ path: "data.csv" }),
      tsv: resolveFileViewer({ path: "data.tsv" }),
      html: resolveFileViewer({ path: "report.html" }),
      json: resolveFileViewer({ path: "config.json" }),
      py: resolveFileViewer({ path: "script.py" }),
      xlsx: resolveFileViewer({ path: "sheet.xlsx" }),
      bin: resolveFileViewer({ path: "archive.bin" }),
    }).toStrictEqual({
      image: { viewer: "image", isGallery: false, supportsSourceToggle: false },
      gallery: {
        viewer: "image",
        isGallery: true,
        supportsSourceToggle: false,
      },
      audio: { viewer: "audio", supportsSourceToggle: false },
      video: { viewer: "video", supportsSourceToggle: false },
      pdf: { viewer: "pdf", supportsSourceToggle: false },
      markdown: { viewer: "markdown", supportsSourceToggle: true },
      csv: { viewer: "table", delimiter: ",", supportsSourceToggle: true },
      tsv: { viewer: "table", delimiter: "\t", supportsSourceToggle: true },
      html: { viewer: "static-html", supportsSourceToggle: true },
      json: { viewer: "code", supportsSourceToggle: false },
      py: { viewer: "code", supportsSourceToggle: false },
      xlsx: { viewer: "file-card", supportsSourceToggle: false },
      bin: { viewer: "file-card", supportsSourceToggle: false },
    });
  });
});
