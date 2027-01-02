import { createAppleContainerRuntime } from "../apple-container/runtime";
import { probeNativeIsolation } from "../isolated/adapter";
import type { ShellKind } from "../types";
import { detectLocalShells } from "./shell-program";

export type HostOs = "darwin" | "linux" | "win32";
export type HostIsolationTier = "direct" | "os" | "container";

export interface HostCapabilitiesResult {
  readonly os: HostOs | null;
  readonly arch: string;
  readonly shells: readonly ShellKind[];
  readonly supportedIsolationTiers: readonly HostIsolationTier[];
}

function mapNodePlatform(platform: NodeJS.Platform): HostOs | null {
  if (platform === "darwin" || platform === "linux" || platform === "win32") {
    return platform;
  }
  return null;
}

/**
 * Probe the current host for OS, architecture, shells, and runnable Isolation Tiers.
 *
 * `direct` is always available. `os` and `container` are included only when
 * their probes succeed so a Computer never advertises an unusable tier.
 */
export async function probeHostCapabilities(): Promise<HostCapabilitiesResult> {
  const os = mapNodePlatform(process.platform);
  const { arch } = process;
  const shells = detectLocalShells();
  const supportedIsolationTiers: HostIsolationTier[] = ["direct"];

  const [nativeProbe, containerProbe] = await Promise.all([
    probeNativeIsolation().catch(() => ({ available: false })),
    os === "darwin"
      ? createAppleContainerRuntime()
          .probe()
          .catch(() => ({ available: false }))
      : Promise.resolve({ available: false }),
  ]);

  if (nativeProbe.available) {
    supportedIsolationTiers.push("os");
  }
  if (containerProbe.available) {
    supportedIsolationTiers.push("container");
  }

  return {
    os,
    arch,
    shells,
    supportedIsolationTiers,
  };
}
