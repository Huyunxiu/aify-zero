import * as React from "react";
import { useTranslation } from "react-i18next";

import { DeliverableSourceView, useDeliverableTextSource } from "./source-view";

/** Parse RFC 4180 delimited text (CSV or TSV) into string rows. */
export function parseDelimitedRows(
  input: string,
  delimiter: "," | "\t" = ","
): string[][] {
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
    } else if (ch === delimiter) {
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

/** Convenience alias kept for CSV callers and tests. */
export function parseCsvRows(input: string): string[][] {
  return parseDelimitedRows(input, ",");
}

export type CsvPreviewProps = {
  readonly url?: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly text?: string;
  readonly delimiter?: "," | "\t";
};

/** Tabular CSV/TSV previewer with raw source toggle. */
export function CsvPreview({
  url,
  filename,
  mode,
  text,
  delimiter = ",",
}: CsvPreviewProps) {
  const { t } = useTranslation();
  const source = useDeliverableTextSource({ url, text });
  const rows = React.useMemo(
    () => parseDelimitedRows(source.content, delimiter),
    [source.content, delimiter]
  );

  if (mode === "source") {
    return (
      <DeliverableSourceView
        content={source.content}
        filename={filename}
        id={url ?? filename}
        isError={source.isError}
        isPending={source.isPending}
      />
    );
  }

  if (source.isPending) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("outputs.loading")}
      </p>
    );
  }
  if (source.isError) {
    return (
      <p className="p-4 text-destructive text-sm">{t("outputs.unavailable")}</p>
    );
  }

  const [header, ...bodyRows] = rows;
  if (!header || header.length === 0) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("outputs.unavailable")}
      </p>
    );
  }

  return (
    <div
      className="h-full overflow-auto p-4"
      data-part="deliverable-csv-preview"
    >
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-muted text-foreground">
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
