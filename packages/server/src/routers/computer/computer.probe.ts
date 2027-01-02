import type {
  ComputerOs,
  ComputerShellKind,
  IsolationTier,
} from "@workspace/agent-client";
import {
  createAppleContainerRuntime,
  detectLocalShells,
  probeNativeIsolation,
} from "@workspace/sandbox";

export interface LocalComputerProbeResult {
  readonly os: ComputerOs | null;
  readonly arch: string;
  readonly shells: readonly ComputerShellKind[];
  readonly supportedIsolationTiers: readonly IsolationTier[];
}

export type LocalComputerProbeFn = () => Promise<LocalComputerProbeResult>;

function mapNodePlatform(platform: NodeJS.Platform): ComputerOs | null {
  if (platform === "darwin" || platform === "linux" || platform === "win32") {
    return platform;
  }
  return null;
}

/**
 * Probe the current control-plane host for OS, shells, and runnable Isolation Tiers.
 *
 * `direct` is always supported locally; `os` and `container` are included only
 * when their real local probes succeed so the Local Computer never advertises an
 * unusable tier.
 */
export async function probeLocalComputer(): Promise<LocalComputerProbeResult> {
  const os = mapNodePlatform(process.platform);
  const { arch } = process;
  const shells = detectLocalShells();

  const supportedIsolationTiers: IsolationTier[] = ["direct"];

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
