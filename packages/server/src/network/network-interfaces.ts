/**
 * Local network interface discovery with virtual/Docker/VM NIC filtering
 * and read-only Tailscale CGNAT (`100.64.0.0/10`) classification.
 */
import os from "node:os";

export interface DiscoveredInterface {
  readonly kind: "lan" | "tailnet";
  readonly address: string;
  readonly interfaceName: string;
  readonly label: string;
}

/** Interface name prefixes belonging to containers, VMs, tunnels, or OS-private bridges. */
const VIRTUAL_INTERFACE_PATTERNS: readonly RegExp[] = [
  /^lo\d*$/iu,
  /^docker\d*$/iu,
  /^br-/iu,
  /^veth/iu,
  /^virbr/iu,
  /^vmnet/iu,
  /^vboxnet/iu,
  /^podman/iu,
  /^cni/iu,
  /^flannel/iu,
  /^calico/iu,
  /^kube/iu,
  /^lxc/iu,
  /^lxd/iu,
  /^awdl/iu,
  /^llw/iu,
  /^anpi/iu,
  /^ap\d+$/iu,
  /^bridge\d*$/iu,
  /^utun\d*$/iu,
  /^tun\d*$/iu,
  /^tap\d*$/iu,
  /^wg\d*$/iu,
  /^zt/iu,
  /^vethernet/iu,
  /hyper-v/iu,
  /wsl/iu,
  /virtualbox/iu,
  /vmware/iu,
  /parallels/iu,
];

const TAILSCALE_INTERFACE_PATTERN = /^(?:tailscale|utun|ts)/iu;

function parseIpv4Octets(
  address: string
): readonly [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums = parts.map(Number);
  if (
    nums.some((num) => !Number.isInteger(num) || num < 0 || num > 255) ||
    nums.length !== 4
  ) {
    return null;
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** True for RFC 3927 link-local IPv4 addresses (`169.254.0.0/16`). */
export function isLinkLocalIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  return octets !== null && octets[0] === 169 && octets[1] === 254;
}

/** True for loopback IPv4 addresses (`127.0.0.0/8`). */
export function isLoopbackIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  return octets !== null && octets[0] === 127;
}

/** True for RFC 6598 CGNAT (`100.64.0.0/10`), used by Tailscale Tailnet IPs. */
export function isTailscaleCgnatIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  return (
    octets !== null && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
  );
}

/** True for RFC 1918 private LAN IPv4 ranges (`10/8`, `172.16/12`, `192.168/16`). */
export function isPrivateLanIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  if (octets === null) {
    return false;
  }
  if (octets[0] === 10) {
    return true;
  }
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) {
    return true;
  }
  return octets[0] === 192 && octets[1] === 168;
}

/** True when the OS interface name belongs to a virtual, container, or VM adapter. */
export function isVirtualInterfaceName(name: string): boolean {
  const trimmed = name.trim();
  return VIRTUAL_INTERFACE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function interfaceRank(name: string): number {
  const lower = name.toLowerCase();
  if (lower === "en0" || lower === "eth0" || lower === "wlan0") {
    return 0;
  }
  if (/^(?:en|eth|wlan|wi-fi|wifi)/u.test(lower)) {
    return 1;
  }
  return 2;
}

/**
 * Inspect OS network interfaces and return clean LAN and Tailnet IPv4 candidates.
 *
 * Filters loopback, link-local (`169.254.0.0/16`), Docker, VM, and bridge virtual
 * interfaces while recognizing Tailscale CGNAT (`100.64.0.0/10`) addresses.
 */
export function discoverLocalNetworkInterfaces(
  table: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): DiscoveredInterface[] {
  const seen = new Set<string>();
  const lan: DiscoveredInterface[] = [];
  const tailnet: DiscoveredInterface[] = [];

  for (const [interfaceName, entries] of Object.entries(table)) {
    if (!entries) {
      continue;
    }
    for (const info of entries) {
      if (info.internal) {
        continue;
      }
      const isIpv4 = info.family === "IPv4" || (info.family as unknown) === 4;
      if (!isIpv4) {
        continue;
      }
      const address = info.address.trim();
      if (
        address.length === 0 ||
        seen.has(address) ||
        isLoopbackIpv4(address) ||
        isLinkLocalIpv4(address)
      ) {
        continue;
      }

      // Recognize Tailscale CGNAT before filtering `utun*`, because macOS mounts
      // Tailscale on `utunN` interfaces.
      if (
        isTailscaleCgnatIpv4(address) &&
        TAILSCALE_INTERFACE_PATTERN.test(interfaceName)
      ) {
        seen.add(address);
        tailnet.push({
          kind: "tailnet",
          address,
          interfaceName,
          label: `Tailscale (${address})`,
        });
        continue;
      }

      if (isVirtualInterfaceName(interfaceName)) {
        continue;
      }

      if (isPrivateLanIpv4(address)) {
        seen.add(address);
        lan.push({
          kind: "lan",
          address,
          interfaceName,
          label: `${interfaceName} (${address})`,
        });
      }
    }
  }

  lan.sort(
    (a, b) =>
      interfaceRank(a.interfaceName) - interfaceRank(b.interfaceName) ||
      a.interfaceName.localeCompare(b.interfaceName) ||
      a.address.localeCompare(b.address)
  );
  tailnet.sort(
    (a, b) =>
      a.interfaceName.localeCompare(b.interfaceName) ||
      a.address.localeCompare(b.address)
  );

  return [...lan, ...tailnet];
}
