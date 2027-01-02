/**
 * Zero-dependency mDNS / DNS-SD broadcaster for `_aify-brain._tcp.local`.
 *
 * Advertises PTR, SRV, TXT (`brainId`, `name`, `v=1`), and A records over UDP
 * multicast `224.0.0.251:5353` when LAN access and mDNS are enabled, answers
 * incoming LAN queries, and sends TTL=0 goodbye packets on shutdown.
 */
import dgram from "node:dgram";
import os from "node:os";

import { logger } from "@workspace/shared/logger";

export const MDNS_MULTICAST_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;
export const MDNS_SERVICE_TYPE = "_aify-brain._tcp.local";
export const MDNS_META_QUERY = "_services._dns-sd._udp.local";
export const MDNS_PROTOCOL_VERSION = "1";

const DNS_TYPE_A = 1;
const DNS_TYPE_PTR = 12;
const DNS_TYPE_TXT = 16;
const DNS_TYPE_SRV = 33;
const DNS_TYPE_ANY = 255;
const DNS_CLASS_IN = 1;
const DNS_CLASS_IN_FLUSH = 0x80_01;
const DEFAULT_TTL_SECONDS = 120;

export interface MdnsServiceDescriptor {
  readonly brainId: string;
  readonly name: string;
  readonly port: number;
  readonly addresses: readonly string[];
  readonly hostname?: string;
}

export interface MdnsUdpSocket {
  bind(port: number, callback?: () => void): void;
  addMembership(multicastAddress: string, multicastInterface?: string): void;
  setMulticastTTL(ttl: number): void;
  setMulticastLoopback(flag: boolean): void;
  send(
    msg: Uint8Array,
    port: number,
    address: string,
    callback?: (error: Error | null) => void
  ): void;
  on(event: "message", listener: (msg: Buffer) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  off?: (event: "error", listener: (error: Error) => void) => this;
  close(callback?: () => void): void;
  unref?: () => void;
}

export interface MdnsAdvertiserHandle {
  readonly active: boolean;
  readonly instanceName: string;
  readonly serviceType: string;
  update(descriptor: MdnsServiceDescriptor): void;
  stop(): Promise<void>;
}

/** Sanitize a DNS label segment for `.local` hostnames and service instance names. */
export function sanitizeMdnsLabel(
  raw: string,
  fallback = "aify-brain"
): string {
  const cleaned = raw
    .trim()
    .replace(/\.local$/iu, "")
    .replace(/[^A-Za-z0-9-]/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}

/** Build the TXT record entries required by AIFY0-341 (`brainId`, `name`, `v=1`). */
export function buildMdnsTxtEntries(descriptor: {
  readonly brainId: string;
  readonly name: string;
}): readonly string[] {
  return [
    `brainId=${descriptor.brainId}`,
    `name=${descriptor.name.slice(0, 128)}`,
    `v=${MDNS_PROTOCOL_VERSION}`,
  ];
}

function encodeDnsName(name: string): Buffer {
  const labels = name
    .replace(/\.$/u, "")
    .split(".")
    .filter((label) => label.length > 0);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const bytes = Buffer.from(label, "utf-8");
    const len = Math.min(63, bytes.byteLength);
    parts.push(Buffer.from([len]), bytes.subarray(0, len));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function encodeResourceRecord(record: {
  readonly name: string;
  readonly type: number;
  readonly rrClass: number;
  readonly ttl: number;
  readonly rdata: Buffer;
}): Buffer {
  const nameBuf = encodeDnsName(record.name);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(record.type, 0);
  meta.writeUInt16BE(record.rrClass, 2);
  meta.writeUInt32BE(record.ttl, 4);
  meta.writeUInt16BE(record.rdata.byteLength, 8);
  return Buffer.concat([nameBuf, meta, record.rdata]);
}

function encodeTxtRdata(entries: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const bytes = Buffer.from(entry, "utf-8").subarray(0, 255);
    chunks.push(Buffer.from([bytes.byteLength]), bytes);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : Buffer.from([0]);
}

function encodeSrvRdata(port: number, targetHost: string): Buffer {
  const header = Buffer.alloc(6);
  // Priority = 0, weight = 0, target TCP port.
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(port, 4);
  return Buffer.concat([header, encodeDnsName(targetHost)]);
}

function encodeIpv4Rdata(address: string): Buffer | null {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  return Buffer.from(parts);
}

function buildNames(descriptor: MdnsServiceDescriptor): {
  readonly hostFqdn: string;
  readonly instanceFqdn: string;
} {
  const hostLabel = sanitizeMdnsLabel(descriptor.hostname ?? os.hostname());
  const shortId = sanitizeMdnsLabel(
    descriptor.brainId.replace(/^aify_br_/u, "").slice(0, 8),
    "brain"
  );
  const instanceLabel = `${hostLabel}-${shortId}`.slice(0, 63);
  return {
    hostFqdn: `${hostLabel}.local`,
    instanceFqdn: `${instanceLabel}.${MDNS_SERVICE_TYPE}`,
  };
}

/** Encode an mDNS response packet advertising (or withdrawing with `ttl = 0`) the Brain. */
export function encodeMdnsResponse(
  descriptor: MdnsServiceDescriptor,
  ttl: number = DEFAULT_TTL_SECONDS
): Buffer {
  const { hostFqdn, instanceFqdn } = buildNames(descriptor);
  const answers: Buffer[] = [
    encodeResourceRecord({
      name: MDNS_META_QUERY,
      type: DNS_TYPE_PTR,
      rrClass: DNS_CLASS_IN,
      ttl,
      rdata: encodeDnsName(MDNS_SERVICE_TYPE),
    }),
    encodeResourceRecord({
      name: MDNS_SERVICE_TYPE,
      type: DNS_TYPE_PTR,
      rrClass: DNS_CLASS_IN,
      ttl,
      rdata: encodeDnsName(instanceFqdn),
    }),
    encodeResourceRecord({
      name: instanceFqdn,
      type: DNS_TYPE_SRV,
      rrClass: DNS_CLASS_IN_FLUSH,
      ttl,
      rdata: encodeSrvRdata(descriptor.port, hostFqdn),
    }),
    encodeResourceRecord({
      name: instanceFqdn,
      type: DNS_TYPE_TXT,
      rrClass: DNS_CLASS_IN_FLUSH,
      ttl,
      rdata: encodeTxtRdata(buildMdnsTxtEntries(descriptor)),
    }),
  ];

  for (const addr of descriptor.addresses) {
    const rdata = encodeIpv4Rdata(addr);
    if (rdata !== null) {
      answers.push(
        encodeResourceRecord({
          name: hostFqdn,
          type: DNS_TYPE_A,
          rrClass: DNS_CLASS_IN_FLUSH,
          ttl,
          rdata,
        })
      );
    }
  }

  // DNS header: ID=0, QR=1 (Response) + AA=1 (Authoritative), QD=0, AN=answers.length, NS=0, AR=0.
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x84_00, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(answers.length, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);
  return Buffer.concat([header, ...answers]);
}

function readDnsName(
  buffer: Buffer,
  startOffset: number
): { readonly name: string; readonly nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let returnOffset = startOffset;
  let guard = 0;

  while (offset < buffer.byteLength && guard++ < 64) {
    const length = buffer[offset]!;
    if (length === 0) {
      if (!jumped) {
        returnOffset = offset + 1;
      }
      return { name: labels.join("."), nextOffset: returnOffset };
    }
    // Compression pointer (top two bits set)
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= buffer.byteLength) {
        return null;
      }
      const pointer = ((length & 0x3f) << 8) | buffer[offset + 1]!;
      if (!jumped) {
        returnOffset = offset + 2;
        jumped = true;
      }
      offset = pointer;
      continue;
    }
    if (offset + 1 + length > buffer.byteLength) {
      return null;
    }
    labels.push(
      buffer.subarray(offset + 1, offset + 1 + length).toString("utf-8")
    );
    offset += 1 + length;
  }
  return null;
}

/** Parse incoming mDNS query questions (returns lowercase QNAME + QTYPE pairs). */
export function parseMdnsQueryQuestions(
  packet: Buffer
): readonly { readonly name: string; readonly type: number }[] {
  if (packet.byteLength < 12) {
    return [];
  }
  const flags = packet.readUInt16BE(2);
  // Ignore responses (QR bit set).
  if ((flags & 0x80_00) !== 0) {
    return [];
  }
  const qdCount = packet.readUInt16BE(4);
  const questions: { readonly name: string; readonly type: number }[] = [];
  let offset = 12;
  for (let i = 0; i < qdCount; i++) {
    const decoded = readDnsName(packet, offset);
    if (decoded === null || decoded.nextOffset + 4 > packet.byteLength) {
      break;
    }
    const qtype = packet.readUInt16BE(decoded.nextOffset);
    questions.push({
      name: decoded.name.toLowerCase(),
      type: qtype,
    });
    offset = decoded.nextOffset + 4;
  }
  return questions;
}

/**
 * Start an mDNS advertiser for `_aify-brain._tcp.local`.
 *
 * Gracefully degrades to `active: false` if the host OS or sandbox prevents
 * binding UDP multicast port 5353.
 */
export async function startMdnsAdvertiser(
  initialDescriptor: MdnsServiceDescriptor,
  options: {
    readonly createSocket?: () => MdnsUdpSocket;
  } = {}
): Promise<MdnsAdvertiserHandle> {
  let descriptor = initialDescriptor;
  let closed = false;
  let active = false;
  const { instanceFqdn } = buildNames(descriptor);

  const socket: MdnsUdpSocket =
    options.createSocket?.() ??
    (dgram.createSocket({
      type: "udp4",
      reuseAddr: true,
    }) as unknown as MdnsUdpSocket);

  const sendPacket = (packet: Buffer): void => {
    if (closed || !active) {
      return;
    }
    try {
      socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDR, (error) => {
        if (error) {
          logger.debug("[mdns] failed to send multicast packet", error);
        }
      });
    } catch {
      // Ignore transient socket send failures.
    }
  };

  socket.on("error", (error) => {
    logger.debug("[mdns] socket error", error);
  });

  socket.on("message", (msg) => {
    if (closed || !active) {
      return;
    }
    const questions = parseMdnsQueryQuestions(msg);
    if (questions.length === 0) {
      return;
    }
    const names = buildNames(descriptor);
    const matches = questions.some((q) => {
      const target = q.name;
      return (
        (target === MDNS_SERVICE_TYPE &&
          (q.type === DNS_TYPE_PTR || q.type === DNS_TYPE_ANY)) ||
        (target === MDNS_META_QUERY &&
          (q.type === DNS_TYPE_PTR || q.type === DNS_TYPE_ANY)) ||
        (target === names.instanceFqdn.toLowerCase() &&
          (q.type === DNS_TYPE_SRV ||
            q.type === DNS_TYPE_TXT ||
            q.type === DNS_TYPE_ANY)) ||
        (target === names.hostFqdn.toLowerCase() &&
          (q.type === DNS_TYPE_A || q.type === DNS_TYPE_ANY))
      );
    });
    if (matches) {
      sendPacket(encodeMdnsResponse(descriptor, DEFAULT_TTL_SECONDS));
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onBindError = (error: Error): void => {
        socket.off?.("error", onBindError);
        reject(error);
      };
      socket.on("error", onBindError);
      socket.bind(MDNS_PORT, () => {
        socket.off?.("error", onBindError);
        try {
          socket.setMulticastTTL(255);
          socket.setMulticastLoopback(true);
          socket.addMembership(MDNS_MULTICAST_ADDR);
          socket.unref?.();
          active = true;
          resolve();
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });

    // Send initial announcement packet.
    sendPacket(encodeMdnsResponse(descriptor, DEFAULT_TTL_SECONDS));
  } catch (error) {
    logger.warn(
      "[mdns] unable to bind UDP 5353 multicast; continuing without mDNS broadcast",
      error
    );
    active = false;
    try {
      socket.close();
    } catch {
      // Ignore close error on failed bind.
    }
  }

  return {
    get active(): boolean {
      return active && !closed;
    },
    instanceName: instanceFqdn,
    serviceType: MDNS_SERVICE_TYPE,
    update(next: MdnsServiceDescriptor): void {
      descriptor = next;
      if (active && !closed) {
        sendPacket(encodeMdnsResponse(descriptor, DEFAULT_TTL_SECONDS));
      }
    },
    async stop(): Promise<void> {
      if (closed) {
        return;
      }
      const shouldSendGoodbye = active;
      closed = true;
      active = false;
      if (shouldSendGoodbye) {
        // RFC 6762 goodbye packet (TTL = 0) so peers evict the stale record promptly.
        const { promise: goodbyeSent, resolve: resolveGoodbye } =
          Promise.withResolvers<undefined>();
        let settled = false;
        const finish = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolveGoodbye(undefined);
        };
        const timer = setTimeout(finish, 200);
        timer.unref();
        try {
          socket.send(
            encodeMdnsResponse(descriptor, 0),
            MDNS_PORT,
            MDNS_MULTICAST_ADDR,
            finish
          );
        } catch {
          finish();
        }
        await goodbyeSent;
      }
      await new Promise<void>((resolve) => {
        try {
          socket.close(() => {
            resolve();
          });
        } catch {
          resolve();
        }
      });
    },
  };
}
