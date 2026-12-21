import { z } from "zod";

/** GitHub repository queried by the macOS desktop updater. */
export const DESKTOP_UPDATE_GITHUB_REPO = {
  owner: "Huyunxiu",
  repo: "aify-zero",
} as const;

/** Environment variable that overrides the GitHub Releases API endpoint for local rehearsal. */
export const DESKTOP_UPDATE_API_URL_ENV = "AIFY_UPDATE_API_URL";

/** Preference controlling whether updates download automatically or on click. */
export const UpdateModeSchema = z.enum(["automatic", "manual"]);
export type UpdateMode = z.infer<typeof UpdateModeSchema>;

/** Channel selected locally on the machine (`stable` or `beta`). */
export const UpdateChannelSchema = z.enum(["stable", "beta"]);
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>;

/** Persisted desktop update preferences. */
export const UpdatePreferencesSchema = z.object({
  mode: UpdateModeSchema,
  channel: UpdateChannelSchema,
});
export type UpdatePreferences = z.infer<typeof UpdatePreferencesSchema>;

/** Partial preference update sent from the renderer to the main process. */
export const UpdatePreferencesPatchSchema = UpdatePreferencesSchema.partial();
export type UpdatePreferencesPatch = z.infer<
  typeof UpdatePreferencesPatchSchema
>;

const HttpUrlSchema = z.url().refine(
  (value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  },
  { message: "URL must use http or https" }
);

/** Architecture-specific static JSON manifest attached to a GitHub Release. */
export const UpdateManifestSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  url: HttpUrlSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  size: z.number().int().positive(),
  pub_date: z.string().min(1),
  notes: z.string().optional(),
});
export type UpdateManifest = z.infer<typeof UpdateManifestSchema>;

/** Progress telemetry reported while streaming an update archive. */
export type UpdateProgress = {
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
};

/** Discriminated union of all desktop updater states. */
export type DesktopUpdateStatus =
  | { readonly state: "idle" }
  | { readonly state: "checking" }
  | { readonly state: "up-to-date"; readonly checkedAt: string }
  | {
      readonly state: "available";
      readonly version: string;
      readonly releaseNotes?: string;
      readonly publishedAt?: string;
    }
  | {
      readonly state: "downloading";
      readonly version: string;
      readonly progress: UpdateProgress;
    }
  | { readonly state: "verifying"; readonly version: string }
  | {
      readonly state: "ready";
      readonly version: string;
      readonly releaseNotes?: string;
    }
  | {
      readonly state: "error";
      readonly message: string;
      readonly version?: string;
      readonly canRetry: boolean;
    };

/** Complete state snapshot pushed from the main process to the renderer. */
export type DesktopUpdateSnapshot = {
  readonly currentVersion: string;
  readonly supported: boolean;
  readonly preferences: UpdatePreferences;
  readonly status: DesktopUpdateStatus;
};

/** Bridge surface exposed on `window.aifyDesktop.updates`. */
export type DesktopUpdatesBridge = {
  getState(): Promise<DesktopUpdateSnapshot>;
  onState(listener: (snapshot: DesktopUpdateSnapshot) => void): number;
  offState(id: number): void;
  check(): Promise<DesktopUpdateSnapshot>;
  download(): Promise<DesktopUpdateSnapshot>;
  cancelDownload(): Promise<DesktopUpdateSnapshot>;
  install(): Promise<void>;
  setPreferences(patch: UpdatePreferencesPatch): Promise<DesktopUpdateSnapshot>;
};

/** Return the per-architecture manifest asset name for a macOS build. */
export function macUpdateManifestFilename(arch: string): string {
  return `update-darwin-${arch}.json`;
}
