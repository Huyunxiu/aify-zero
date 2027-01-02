import type {
  ComputerOs,
  ComputerShellKind,
  IsolationTier,
} from "@workspace/agent-client";
import { probeHostCapabilities } from "@workspace/sandbox";

export interface LocalComputerProbeResult {
  readonly os: ComputerOs | null;
  readonly arch: string;
  readonly shells: readonly ComputerShellKind[];
  readonly supportedIsolationTiers: readonly IsolationTier[];
}

export type LocalComputerProbeFn = () => Promise<LocalComputerProbeResult>;

/**
 * Probe the current control-plane host for OS, shells, and runnable Isolation Tiers.
 *
 * Delegates to `@workspace/sandbox`'s unified `probeHostCapabilities` so Local
 * Computer and Remote Worker hosts share one authoritative probe.
 */
export async function probeLocalComputer(): Promise<LocalComputerProbeResult> {
  return await probeHostCapabilities();
}
