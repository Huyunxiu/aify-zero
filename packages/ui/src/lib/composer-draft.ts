import type { FileUIPart } from "ai";
import { nanoid } from "nanoid";

/**
 * One Attachment in a Draft.
 *
 * The bytes stay beside the object URL, so a send reads them from the blob
 * instead of fetching them back through the URL.
 */
export type ComposerDraftFile = FileUIPart & {
  blob: Blob;
  id: string;
};

/** What the editor holds: the text it shows and the document behind it. */
export type ComposerDraftContent = {
  doc: unknown;
  /** The editor's own emptiness, before Attachments are counted. */
  isTextEmpty: boolean;
  text: string;
};

/** What a Draft hands to one send. The files are detached, and their URLs still live. */
export type ComposerDraftSnapshot = {
  doc: unknown;
  files: ComposerDraftFile[];
  text: string;
};

/** What the parts of the Composer read. Its identity changes on every change. */
export type ComposerDraftState = {
  doc: unknown;
  files: readonly ComposerDraftFile[];
  isEmpty: boolean;
  text: string;
};

export type ComposerDraftError = {
  code: "accept" | "max_file_size";
  message: string;
};

/** The browser primitives a Draft needs. A test supplies its own. */
export type ComposerDraftPorts = {
  createObjectUrl: (blob: Blob) => string;
  readAsDataUrl: (blob: Blob) => Promise<string | null>;
  revokeObjectUrl: (url: string) => void;
};

/** The only two writes a Draft makes into the editor that renders it. */
export type ComposerEditorPort = {
  clear: () => void;
  write: (doc: unknown, text: string) => void;
};

export type ComposerDraftOptions = {
  accept?: string;
  maxFileSize?: number;
  onError?: (error: ComposerDraftError) => void;
  ports: ComposerDraftPorts;
};

/** One Question, ready to send: its text and its Attachments. */
export type ComposerQuestion = {
  files: FileUIPart[];
  text: string;
};

const matchesAccept = (accept: string | undefined, file: File): boolean => {
  if (accept === undefined || accept.trim() === "") {
    return true;
  }

  return accept.split(",").some((raw) => {
    const pattern = raw.trim();
    if (pattern === "") {
      return false;
    }
    if (pattern.endsWith("/*")) {
      return file.type.startsWith(pattern.slice(0, -1));
    }
    return file.type === pattern;
  });
};

/**
 * Holds the Draft of one Composer: its text, its editor document, and its
 * Attachments.
 *
 * The module owns the order of a send. A send takes the Draft, converts the
 * Attachments, hands them to the caller, and disposes the files. On failure it
 * restores the Draft only while the Draft is still empty; a Draft the reader
 * refilled stays as it is, and the files of the failed send are disposed.
 *
 * Every browser primitive arrives through {@link ComposerDraftPorts}, so the
 * whole lifecycle runs in a plain node test.
 */
export const createComposerDraft = ({
  accept,
  maxFileSize,
  onError,
  ports,
}: ComposerDraftOptions) => {
  const listeners = new Set<() => void>();
  // URLs detached for an in-flight send, so an unmount still revokes them.
  const inFlightUrls = new Set<string>();
  let editor: ComposerEditorPort | null = null;
  let files: ComposerDraftFile[] = [];
  let text = "";
  let doc: unknown = null;
  let textIsEmpty = true;
  let state: ComposerDraftState = {
    doc,
    files,
    isEmpty: true,
    text,
  };

  const publish = () => {
    state = { doc, files, isEmpty: textIsEmpty && files.length === 0, text };
    for (const listener of listeners) {
      listener();
    }
  };

  const revoke = (revoked: readonly ComposerDraftFile[]) => {
    for (const file of revoked) {
      ports.revokeObjectUrl(file.url);
    }
  };

  const take = (): ComposerDraftSnapshot => {
    const snapshot = { doc, files, text };
    for (const file of files) {
      inFlightUrls.add(file.url);
    }
    files = [];
    text = "";
    doc = null;
    textIsEmpty = true;
    editor?.clear();
    publish();
    return snapshot;
  };

  const restore = (snapshot: ComposerDraftSnapshot) => {
    ({ files } = snapshot);
    ({ text } = snapshot);
    ({ doc } = snapshot);
    textIsEmpty = text === "";
    for (const file of files) {
      inFlightUrls.delete(file.url);
    }
    editor?.write(snapshot.doc, snapshot.text);
    publish();
  };

  const disposeFiles = (disposed: readonly ComposerDraftFile[]) => {
    for (const file of disposed) {
      inFlightUrls.delete(file.url);
    }
    revoke(disposed);
  };

  return {
    /** The limits this Draft holds, so the file input shows the same ones. */
    limits: { accept, maxFileSize },

    /** Adds Attachments that pass the limits. A refused file never enters the Draft. */
    add(input: File[] | FileList) {
      const incoming = [...input];
      if (incoming.length === 0) {
        return;
      }

      const accepted = incoming.filter((file) => matchesAccept(accept, file));
      if (accepted.length === 0) {
        onError?.({
          code: "accept",
          message: "No files match the accepted types.",
        });
        return;
      }

      const sized = accepted.filter(
        (file) => maxFileSize === undefined || file.size <= maxFileSize
      );
      if (sized.length === 0) {
        onError?.({
          code: "max_file_size",
          message: "All files exceed the maximum size.",
        });
        return;
      }

      files = [
        ...files,
        ...sized.map((file) => ({
          blob: file,
          filename: file.name,
          id: nanoid(),
          mediaType: file.type,
          type: "file" as const,
          url: ports.createObjectUrl(file),
        })),
      ];
      publish();
    },

    /** Revokes every URL this Draft still holds. Runs once, when the Composer goes. */
    dispose() {
      revoke(files);
      files = [];
      for (const url of inFlightUrls) {
        ports.revokeObjectUrl(url);
      }
      inFlightUrls.clear();
    },

    getState: () => state,

    /**
     * Sends the Draft once, in the one order that keeps a failed send
     * recoverable.
     */
    async send(submit: (question: ComposerQuestion) => Promise<void> | void) {
      const snapshot = take();

      try {
        const converted = await Promise.all(
          snapshot.files.map(async (file) => {
            const dataUrl = await ports.readAsDataUrl(file.blob);
            // A blob that will not read keeps its URL, so the file still sends.
            return {
              filename: file.filename,
              mediaType: file.mediaType,
              type: "file" as const,
              url: dataUrl ?? file.url,
            };
          })
        );
        await submit({ files: converted, text: snapshot.text });
        disposeFiles(snapshot.files);
      } catch {
        if (state.isEmpty) {
          restore(snapshot);
          return;
        }
        disposeFiles(snapshot.files);
      }
    },

    /** Removes one Attachment and revokes its URL. */
    remove(id: string) {
      const found = files.find((file) => file.id === id);
      if (found === undefined) {
        return;
      }
      ports.revokeObjectUrl(found.url);
      files = files.filter((file) => file.id !== id);
      publish();
    },

    setEditor(port: ComposerEditorPort | null) {
      editor = port;
    },

    /** Records what the editor holds. The editor is the source of the text. */
    setFromEditor(content: ComposerDraftContent) {
      ({ doc } = content);
      ({ text } = content);
      textIsEmpty = content.isTextEmpty;
      publish();
    },

    /** Writes plain text into the Draft and editor without sending (used by `ui/message` prefill). */
    setText(nextText: string) {
      doc = null;
      text = nextText;
      textIsEmpty = nextText.trim() === "";
      editor?.write(null, nextText);
      publish();
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type ComposerDraft = ReturnType<typeof createComposerDraft>;
