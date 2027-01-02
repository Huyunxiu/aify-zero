import { encodeQrMatrix } from "@workspace/ui/lib/qr-matrix";
import { cn } from "@workspace/ui/lib/utils";
import { useMemo } from "react";

export interface QrCodeProps {
  /** UTF-8 string encoded into the QR matrix. */
  readonly value: string;
  /** Accessible label describing what scanning this QR code does. */
  readonly label: string;
  /** Rendered pixel width and height (defaults to 168). */
  readonly size?: number;
  /** Fallback text shown when the payload exceeds supported QR capacity. */
  readonly overflowMessage?: string;
  readonly className?: string;
}

// ISO/IEC 18004 Section 6.5 requires at least 4 modules of light quiet zone.
const QUIET_ZONE_MODULES = 4;

/**
 * Crisp inline SVG QR Code backed by the pure-TS ISO/IEC 18004 encoder.
 *
 * Physical camera scanners require dark modules on a light quiet zone across
 * both light and dark UI themes, so the SVG surface keeps high-contrast black
 * modules on a white quiet zone framed inside a semantic `bg-card border-border`
 * container.
 */
export function QrCode({
  value,
  label,
  size = 168,
  overflowMessage = "QR code unavailable for this payload length.",
  className,
}: QrCodeProps) {
  const pathData = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value);
      const total = matrix.size + QUIET_ZONE_MODULES * 2;
      const segments: string[] = [];
      for (let r = 0; r < matrix.size; r++) {
        const row = matrix.modules[r]!;
        for (let c = 0; c < matrix.size; c++) {
          if (row[c]) {
            segments.push(
              `M${String(c + QUIET_ZONE_MODULES)},${String(r + QUIET_ZONE_MODULES)}h1v1h-1z`
            );
          }
        }
      }
      return {
        total,
        d: segments.join(""),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (pathData === null) {
    return (
      <output
        className={cn(
          "inline-flex items-center justify-center rounded-lg border border-border bg-card px-4 py-3 text-center text-xs text-muted-foreground shadow-2xs",
          className
        )}
      >
        {overflowMessage}
      </output>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex items-center justify-center rounded-lg border border-border bg-card p-2 shadow-2xs",
        className
      )}
    >
      <svg
        role="img"
        aria-label={label}
        width={size}
        height={size}
        viewBox={`0 0 ${String(pathData.total)} ${String(pathData.total)}`}
        shapeRendering="crispEdges"
      >
        <rect
          width={pathData.total}
          height={pathData.total}
          fill="#ffffff"
        />
        <path d={pathData.d} fill="#111111" />
      </svg>
    </div>
  );
}
