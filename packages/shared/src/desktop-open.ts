import z from "zod";

/** Target shape for external OS app discovery. */
export const ExternalOpenTargetKindSchema = z.enum(["file", "directory"]);

export type ExternalOpenTargetKind = z.infer<
  typeof ExternalOpenTargetKindSchema
>;

/** Descriptor used to query OS apps without requiring a file on disk first. */
export const ExternalOpenQuerySchema = z.object({
  kind: ExternalOpenTargetKindSchema,
  filename: z.string().trim().min(1).max(1024),
  mediaType: z.string().trim().min(1).max(255).optional(),
});

export type ExternalOpenQuery = z.infer<typeof ExternalOpenQuerySchema>;

/** One installed OS application that can open a target. */
export interface ExternalAppOption {
  /** Stable identifier registered by the main process for launch validation. */
  readonly id: string;
  /** Localized display name of the application. */
  readonly name: string;
  /** Optional PNG data URL from the OS app icon. */
  readonly iconDataUrl?: string;
  /** Whether the OS considers this app the default handler for the type. */
  readonly isDefault: boolean;
  /** Display tier so the menu keeps top apps visible and collapses overflow. */
  readonly category: "primary" | "other";
}

/** Discovery response for one target descriptor. */
export interface ExternalAppDiscoveryResult {
  readonly apps: readonly ExternalAppOption[];
  /** Whether opening with the OS default handler is allowed. */
  readonly canOpenDefault: boolean;
  /** True when the target is an executable or installer blocked from direct launch. */
  readonly executableRestricted: boolean;
  /** Key used to remember the operator's preferred app for this type. */
  readonly preferenceKey: string;
}

/** Request to open an absolute path with the OS default or a registered app. */
export const OpenPathWithAppInputSchema = z.object({
  targetPath: z.string().trim().min(1),
  appId: z.string().trim().min(1).max(512).optional(),
});

export type OpenPathWithAppInput = z.infer<typeof OpenPathWithAppInputSchema>;

/** Path string schema for revealing a file or folder in the OS file manager. */
export const ShowItemInFolderTargetSchema = z.string().trim().min(1);

/**
 * Single authority for whether an API server origin resolves to the local
 * loopback interface, shared between the Desktop main process and UI.
 */
export function isLoopbackOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const { hostname } = url;
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    hostname.endsWith(".localhost")
  );
}

/** Desktop preload bridge methods for type-aware external app opening. */
export interface DesktopExternalOpenBridge {
  listOpenApps(query: ExternalOpenQuery): Promise<ExternalAppDiscoveryResult>;
  openPathWithApp(input: OpenPathWithAppInput): Promise<void>;
  showItemInFolder(targetPath: string): Promise<void>;
}
