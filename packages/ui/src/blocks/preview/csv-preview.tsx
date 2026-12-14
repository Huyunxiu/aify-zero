import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useOptionalTheme } from "@workspace/ui/blocks/theme-provider";
import { DEFAULT_THEME_ID } from "@workspace/ui/theme";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  CODE_VIEW_STYLE,
  codeViewOptions,
} from "../session-panel/code-preview";

/** Parse RFC 4180 CSV text into string rows while handling quoted commas and newlines. */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") {
        i += 1;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

export type CsvPreviewProps = {
  readonly url?: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly text?: string;
};

/** Tabular CSV previewer with raw source toggle. */
export function CsvPreview({ url, filename, mode, text }: CsvPreviewProps) {
  const { t } = useTranslation();
  const theme = useOptionalTheme();
  const isDark = (theme?.resolvedMode ?? "light") === "dark";
  const themeId = theme?.themeId ?? DEFAULT_THEME_ID;

  const query = useQuery({
    queryKey: ["artifact-csv", url],
    queryFn: async () => {
      if (!url) {
        return "";
      }
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    },
    enabled: text === undefined && url !== undefined,
    retry: false,
  });

  const content = text ?? query.data ?? "";
  const items = React.useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        file: { contents: content, name: filename } satisfies FileContents,
        id: url ?? filename,
        type: "file",
      },
    ],
    [content, filename, url]
  );
  const options = React.useMemo(
    () => codeViewOptions({ isDark, themeId }),
    [isDark, themeId]
  );
  const rows = React.useMemo(() => parseCsvRows(content), [content]);

  if (text === undefined && query.isPending) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("artifacts.loading")}
      </p>
    );
  }
  if (text === undefined && query.isError) {
    return (
      <p className="p-4 text-destructive text-sm">
        {t("artifacts.unavailable")}
      </p>
    );
  }

  if (mode === "source") {
    return (
      <CodeView
        className="h-full"
        items={items}
        options={options}
        style={CODE_VIEW_STYLE}
      />
    );
  }

  const [header, ...bodyRows] = rows;
  if (!header || header.length === 0) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("artifacts.unavailable")}
      </p>
    );
  }

  return (
    <div className="h-full overflow-auto p-4" data-part="artifact-csv-preview">
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-muted text-muted-foreground">
            <tr>
              {header.map((col, idx) => (
                <th
                  className="border-b border-border px-3 py-2 font-medium"
                  key={`${idx}-${col}`}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((cells, rowIdx) => (
              <tr
                className="border-b border-border last:border-b-0 hover:bg-muted/40"
                key={rowIdx}
              >
                {header.map((_col, colIdx) => (
                  <td
                    className="px-3 py-1.5 align-top font-mono text-foreground"
                    key={colIdx}
                  >
                    {cells[colIdx] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
