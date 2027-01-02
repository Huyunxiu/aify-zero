/**
 * Bounded rolling output buffer indexed by monotonic byte offset across
 * interleaved `stdout` and `stderr` chunks for resumable Worker execution.
 */

/** Default maximum retained bytes per active or recently finished exec (8 MiB). */
export const DEFAULT_EXEC_BUFFER_MAX_BYTES = 8 * 1024 * 1024;

export type ExecOutputChannel = "stdout" | "stderr";

export interface ExecOutputChunk {
  readonly channel: ExecOutputChannel;
  readonly offset: number;
  readonly data: Uint8Array;
}

export interface ExecOutputSlice {
  readonly chunks: readonly ExecOutputChunk[];
  readonly nextByte: number;
  readonly truncatedBytes: number;
}

interface StoredChunk {
  readonly channel: ExecOutputChannel;
  offset: number;
  data: Uint8Array;
}

/**
 * In-memory bounded rolling byte buffer for one Worker command execution.
 *
 * Every appended chunk receives a contiguous byte interval `[offset, nextOffset)`
 * on one unified stream timeline so `stdout` and `stderr` keep their exact
 * interleaving order across reconnect replays.
 */
export class ExecOutputBuffer {
  readonly #maxBytes: number;
  readonly #chunks: StoredChunk[] = [];
  #bufferedBytes = 0;
  #oldestAvailableByte = 0;
  #totalBytes = 0;

  constructor(maxBytes: number = DEFAULT_EXEC_BUFFER_MAX_BYTES) {
    this.#maxBytes = Math.max(1, Math.floor(maxBytes));
  }

  /** Total bytes produced since the command started (next write offset). */
  get totalBytes(): number {
    return this.#totalBytes;
  }

  /** Lowest byte offset still retained in memory. */
  get oldestAvailableByte(): number {
    return this.#oldestAvailableByte;
  }

  /** Bytes currently held in memory. */
  get bufferedBytes(): number {
    return this.#bufferedBytes;
  }

  /** Append one chunk and evict oldest bytes if the rolling cap is exceeded. */
  append(
    channel: ExecOutputChannel,
    chunk: Uint8Array
  ): { readonly offset: number; readonly nextOffset: number } {
    const offset = this.#totalBytes;
    if (chunk.byteLength === 0) {
      return { offset, nextOffset: offset };
    }

    const copy = new Uint8Array(chunk);
    const nextOffset = offset + copy.byteLength;
    this.#totalBytes = nextOffset;

    if (copy.byteLength >= this.#maxBytes) {
      const trimmedStart = copy.byteLength - this.#maxBytes;
      const tail = copy.subarray(trimmedStart);
      this.#chunks.length = 0;
      this.#chunks.push({
        channel,
        offset: offset + trimmedStart,
        data: tail,
      });
      this.#bufferedBytes = tail.byteLength;
      this.#oldestAvailableByte = offset + trimmedStart;
      return { offset, nextOffset };
    }

    this.#chunks.push({ channel, offset, data: copy });
    this.#bufferedBytes += copy.byteLength;

    while (this.#bufferedBytes > this.#maxBytes && this.#chunks.length > 0) {
      const excess = this.#bufferedBytes - this.#maxBytes;
      const head = this.#chunks[0]!;
      if (head.data.byteLength <= excess) {
        this.#chunks.shift();
        this.#bufferedBytes -= head.data.byteLength;
        this.#oldestAvailableByte = head.offset + head.data.byteLength;
      } else {
        head.data = head.data.subarray(excess);
        head.offset += excess;
        this.#bufferedBytes -= excess;
        this.#oldestAvailableByte = head.offset;
      }
    }

    return { offset, nextOffset };
  }

  /** Read all retained chunks starting at `fromByte` (slicing mid-chunk when needed). */
  readFrom(fromByte: number): ExecOutputSlice {
    const requested = Number.isFinite(fromByte)
      ? Math.max(0, Math.floor(fromByte))
      : 0;
    const truncatedBytes = Math.max(0, this.#oldestAvailableByte - requested);
    const startOffset = Math.max(requested, this.#oldestAvailableByte);

    if (startOffset >= this.#totalBytes || this.#chunks.length === 0) {
      return {
        chunks: [],
        nextByte: this.#totalBytes,
        truncatedBytes,
      };
    }

    const result: ExecOutputChunk[] = [];
    for (const chunk of this.#chunks) {
      const chunkEnd = chunk.offset + chunk.data.byteLength;
      if (chunkEnd <= startOffset) {
        continue;
      }
      if (chunk.offset < startOffset) {
        const delta = startOffset - chunk.offset;
        result.push({
          channel: chunk.channel,
          offset: startOffset,
          data: chunk.data.subarray(delta),
        });
      } else {
        result.push({
          channel: chunk.channel,
          offset: chunk.offset,
          data: chunk.data,
        });
      }
    }

    return {
      chunks: result,
      nextByte: this.#totalBytes,
      truncatedBytes,
    };
  }
}
