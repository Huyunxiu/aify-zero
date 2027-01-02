/**
 * Transport-agnostic binary framing and RPC protocol shared between Brain and Worker.
 *
 * Frame layout:
 * - byte 0: protocol version (`WORKER_PROTOCOL_VERSION`)
 * - byte 1: frame type (`RPC_REQ`, `RPC_RES`, `STREAM_DATA`, `STREAM_END`)
 * - bytes 2..5: unsigned 32-bit big-endian UTF-8 header JSON byte length
 * - bytes 6..(6 + headerLen): UTF-8 JSON header
 * - bytes (6 + headerLen)..end: optional raw binary payload
 */
import type { ExecResult, ShellKind } from "@workspace/sandbox";

/** Current wire protocol major version negotiated during `worker.hello`. */
export const WORKER_PROTOCOL_VERSION = 1;

/** Default grace window (45 seconds) for resuming in-flight commands after disconnect. */
export const DEFAULT_EXEC_DISCONNECT_GRACE_MS = 45_000;

/** Custom WebSocket close code signaling that a Computer Token was revoked or rejected. */
export const WORKER_WS_CLOSE_REVOKED = 4401;

/** Custom WebSocket close code signaling an incompatible major protocol version. */
export const WORKER_WS_CLOSE_VERSION_MISMATCH = 4409;

export const FRAME_RPC_REQ = 1;
export const FRAME_RPC_RES = 2;
export const FRAME_STREAM_DATA = 3;
export const FRAME_STREAM_END = 4;

export type WorkerFrameType =
  | typeof FRAME_RPC_REQ
  | typeof FRAME_RPC_RES
  | typeof FRAME_STREAM_DATA
  | typeof FRAME_STREAM_END;

export type WorkerOs = "darwin" | "linux" | "win32";

export type WorkerIsolationTier = "direct" | "os" | "container";

/** Handshake payload returned by `worker.hello`. */
export interface WorkerHelloResult {
  readonly protocolVersion: number;
  readonly os: WorkerOs;
  readonly arch: string;
  readonly hostname: string;
  readonly shells: readonly ShellKind[];
  readonly supportedIsolationTiers: readonly WorkerIsolationTier[];
  readonly capabilities: readonly string[];
  readonly workerVersion: string;
  /** SHA-256 digest of the running standalone bundle when managed by the watchdog. */
  readonly bundleSha256?: string;
}

/** Result of `exec.resume(execId, fromByte)` on reconnect. */
export interface ExecResumeResult {
  readonly execId: string;
  readonly found: boolean;
  readonly state: "running" | "exited" | "error" | "not_found";
  readonly fromByte: number;
  readonly totalBytes: number;
  readonly oldestAvailableByte: number;
  readonly truncatedBytes: number;
}

/** Result of `exec.status({ execId })` inspection. */
export interface ExecStatusResult {
  readonly execId: string;
  readonly found: boolean;
  readonly state: "running" | "exited" | "error" | "not_found";
  readonly totalBytes: number;
  readonly oldestAvailableByte: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly result?: ExecResult;
  readonly error?: WorkerRpcErrorPayload;
}

/** Result of `worker.update` manual self-update trigger. */
export interface WorkerUpdateResult {
  readonly accepted: boolean;
  readonly activeExecCount: number;
  readonly reason?: string;
}

/** Result of negotiating `worker.hello` major version and capabilities. */
export type HandshakeNegotiationResult =
  | {
      readonly compatible: true;
      readonly workerProtocolVersion: number;
      readonly serverProtocolVersion: number;
      readonly capabilities: ReadonlySet<string>;
    }
  | {
      readonly compatible: false;
      readonly workerProtocolVersion: number;
      readonly serverProtocolVersion: number;
      readonly reason: string;
    };

/**
 * Single authoritative handshake negotiation rule:
 * - Major `protocolVersion` must match strictly (fail closed as `version_mismatch`).
 * - Minor Worker versions and capability subsets remain forward-compatible.
 */
export function negotiateWorkerHandshake(
  hello: WorkerHelloResult,
  expectedProtocolVersion: number = WORKER_PROTOCOL_VERSION
): HandshakeNegotiationResult {
  if (hello.protocolVersion !== expectedProtocolVersion) {
    return {
      compatible: false,
      workerProtocolVersion: hello.protocolVersion,
      serverProtocolVersion: expectedProtocolVersion,
      reason: `Protocol version mismatch: worker=${String(hello.protocolVersion)}, server=${String(expectedProtocolVersion)}.`,
    };
  }
  return {
    compatible: true,
    workerProtocolVersion: hello.protocolVersion,
    serverProtocolVersion: expectedProtocolVersion,
    capabilities: new Set(hello.capabilities),
  };
}

/** Raised when a binary frame carries an incompatible wire major version byte. */
export class WorkerProtocolVersionError extends Error {
  readonly code = "WORKER_PROTOCOL_VERSION_MISMATCH";
  readonly receivedVersion: number;
  readonly expectedVersion: number;

  constructor(receivedVersion: number, expectedVersion: number) {
    super(
      `Unsupported worker frame version ${String(receivedVersion)}; expected ${String(expectedVersion)}.`
    );
    this.name = "WorkerProtocolVersionError";
    this.receivedVersion = receivedVersion;
    this.expectedVersion = expectedVersion;
  }
}

/** Structured RPC error payload serialized across the Worker boundary. */
export interface WorkerRpcErrorPayload {
  readonly message: string;
  readonly code?: string;
  readonly name?: string;
  readonly operation?: string;
  readonly path?: string;
  readonly roots?: readonly string[];
  readonly backend?: string;
  readonly options?: readonly string[];
}

export interface RpcReqHeader {
  readonly id: number;
  readonly method: string;
  readonly params?: unknown;
}

export interface RpcResHeader {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: WorkerRpcErrorPayload;
}

export type StreamChannel = "stdout" | "stderr" | "pty" | "bytes";

export interface StreamDataHeader {
  readonly streamId: string;
  readonly channel: StreamChannel;
  readonly seq: number;
  /** Starting byte offset in the resumable exec output stream, when applicable. */
  readonly offset?: number;
}

export interface StreamEndHeader {
  readonly streamId: string;
  readonly result?: unknown;
  readonly error?: WorkerRpcErrorPayload;
}

export type DecodedWorkerFrame =
  | {
      readonly type: typeof FRAME_RPC_REQ;
      readonly header: RpcReqHeader;
      readonly payload: Uint8Array;
    }
  | {
      readonly type: typeof FRAME_RPC_RES;
      readonly header: RpcResHeader;
      readonly payload: Uint8Array;
    }
  | {
      readonly type: typeof FRAME_STREAM_DATA;
      readonly header: StreamDataHeader;
      readonly payload: Uint8Array;
    }
  | {
      readonly type: typeof FRAME_STREAM_END;
      readonly header: StreamEndHeader;
      readonly payload: Uint8Array;
    };

/** Bidirectional frame transport implemented by in-process pipes, Reverse WS, and SSH stdio. */
export interface WorkerTransport {
  send(frame: Uint8Array): void;
  onFrame(listener: (frame: Uint8Array) => void): () => void;
  onClose(listener: (reason?: string) => void): () => void;
  close(code?: number, reason?: string): void;
}

const FRAME_PREFIX_BYTES = 6;
const EMPTY_BYTES = new Uint8Array(0);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Encode a structured header and optional raw binary payload into one protocol frame. */
export function encodeWorkerFrame(
  type: WorkerFrameType,
  header: RpcReqHeader | RpcResHeader | StreamDataHeader | StreamEndHeader,
  payload: Uint8Array = EMPTY_BYTES
): Uint8Array {
  const headerBytes = textEncoder.encode(JSON.stringify(header));
  const frame = new Uint8Array(
    FRAME_PREFIX_BYTES + headerBytes.byteLength + payload.byteLength
  );
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  frame[0] = WORKER_PROTOCOL_VERSION;
  frame[1] = type;
  view.setUint32(2, headerBytes.byteLength, false);
  frame.set(headerBytes, FRAME_PREFIX_BYTES);
  if (payload.byteLength > 0) {
    frame.set(payload, FRAME_PREFIX_BYTES + headerBytes.byteLength);
  }
  return frame;
}

/** Decode one binary protocol frame and validate its header bounds. */
export function decodeWorkerFrame(frame: Uint8Array): DecodedWorkerFrame {
  if (frame.byteLength < FRAME_PREFIX_BYTES) {
    throw new Error("Worker frame is truncated.");
  }
  const [version, type] = frame;
  if (version === undefined || type === undefined) {
    throw new Error("Worker frame is truncated.");
  }
  if (version !== WORKER_PROTOCOL_VERSION) {
    throw new WorkerProtocolVersionError(version, WORKER_PROTOCOL_VERSION);
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const headerLength = view.getUint32(2, false);
  const payloadOffset = FRAME_PREFIX_BYTES + headerLength;
  if (payloadOffset > frame.byteLength) {
    throw new Error("Worker frame header length exceeds frame size.");
  }

  const headerText = textDecoder.decode(
    frame.subarray(FRAME_PREFIX_BYTES, payloadOffset)
  );
  const header = JSON.parse(headerText) as unknown;
  const payload = frame.subarray(payloadOffset);

  switch (type) {
    case FRAME_RPC_REQ: {
      return { type, header: header as RpcReqHeader, payload };
    }
    case FRAME_RPC_RES: {
      return { type, header: header as RpcResHeader, payload };
    }
    case FRAME_STREAM_DATA: {
      return { type, header: header as StreamDataHeader, payload };
    }
    case FRAME_STREAM_END: {
      return { type, header: header as StreamEndHeader, payload };
    }
    default: {
      throw new Error(`Unknown worker frame type: ${String(type)}.`);
    }
  }
}
