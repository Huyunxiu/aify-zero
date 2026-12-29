import { describe, expect, test, vi } from "vitest";

import type {
  ComposerDraftPorts,
  ComposerQuestion,
} from "../src/blocks/composer/composer-draft";
import { createComposerDraft } from "../src/blocks/composer/composer-draft";

const png = (name = "shot.png", bytes = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

interface HarnessOptions {
  accept?: string;
  maxFileSize?: number;
  readAsDataUrl?: (blob: Blob) => string | null;
}

const createHarness = (options: HarnessOptions = {}) => {
  const created: string[] = [];
  const revoked: string[] = [];
  const errors: string[] = [];
  let serial = 0;

  const ports: ComposerDraftPorts = {
    createObjectUrl: () => {
      serial += 1;
      const url = `blob:${serial}`;
      created.push(url);
      return url;
    },
    readAsDataUrl: (blob) =>
      Promise.resolve(
        options.readAsDataUrl
          ? options.readAsDataUrl(blob)
          : `data:${blob.type};base64,${blob.size}`
      ),
    revokeObjectUrl: (url) => {
      revoked.push(url);
    },
  };

  const draft = createComposerDraft({
    accept: options.accept,
    maxFileSize: options.maxFileSize,
    onError: (error) => {
      errors.push(error.code);
    },
    ports,
  });

  return { created, draft, errors, revoked };
};

const createEditor = () => {
  const cleared: string[] = [];
  const written: { doc: unknown; text: string }[] = [];

  return {
    cleared,
    written,
    port: {
      clear: () => {
        cleared.push("cleared");
      },
      write: (doc: unknown, text: string) => {
        written.push({ doc, text });
      },
    },
  };
};

const doc = { type: "doc" };

describe("a Composer Draft", () => {
  test("holds one Attachment per accepted file, and one object URL each", () => {
    const { created, draft } = createHarness({ accept: "image/png" });

    draft.add([png("first.png"), png("second.png")]);

    const { files } = draft.getState();
    expect(created).toHaveLength(2);
    expect(files.map((file) => file.filename)).toStrictEqual([
      "first.png",
      "second.png",
    ]);
    expect(files.map((file) => file.url)).toStrictEqual(created);
    expect(new Set(files.map((file) => file.id)).size).toBe(2);
  });

  test("keeps the bytes, so a send does not fetch them back through the URL", () => {
    const { draft } = createHarness();
    const file = png("kept.png");

    draft.add([file]);

    expect(draft.getState().files[0]?.blob).toBe(file);
  });

  test("is not empty while it holds an Attachment and no text", () => {
    const { draft } = createHarness();

    expect(draft.getState().isEmpty).toBeTruthy();

    draft.add([png()]);

    expect(draft.getState().isEmpty).toBeFalsy();
  });

  test("reports the text the editor pushed, and its empty state", () => {
    const { draft } = createHarness();

    draft.setFromEditor({ doc, isTextEmpty: false, text: "a question" });

    expect(draft.getState()).toMatchObject({
      doc,
      isEmpty: false,
      text: "a question",
    });
  });

  test("refuses a file that does not match the accepted types", () => {
    const { created, draft, errors } = createHarness({ accept: "image/png" });

    draft.add([new File(["notes"], "notes.txt", { type: "text/plain" })]);

    expect(errors).toStrictEqual(["accept"]);
    expect(draft.getState().files).toStrictEqual([]);
    expect(created).toStrictEqual([]);
  });

  test("refuses a file that is over the size limit", () => {
    const { draft, errors } = createHarness({ maxFileSize: 2 });

    draft.add([png("large.png", [1, 2, 3])]);

    expect(errors).toStrictEqual(["max_file_size"]);
    expect(draft.getState().files).toStrictEqual([]);
  });

  test("removes one Attachment and revokes only that URL", () => {
    const { draft, revoked } = createHarness();
    draft.add([png("keep.png"), png("drop.png")]);
    const [keep, drop] = draft.getState().files;

    draft.remove(drop?.id ?? "");

    expect(draft.getState().files.map((file) => file.url)).toStrictEqual([
      keep?.url,
    ]);
    expect(revoked).toStrictEqual([drop?.url]);
  });

  test("revokes every URL it still holds when the Composer goes", () => {
    const { created, draft, revoked } = createHarness();
    draft.add([png("a.png"), png("b.png")]);

    draft.dispose();

    expect(revoked).toStrictEqual(created);
  });
});

describe("a send from a Composer Draft", () => {
  test("takes the Draft before the send settles, and revokes the files after it", async () => {
    const { created, draft, revoked } = createHarness();
    let resolveSubmit!: () => void;
    const submit = vi.fn<(question: ComposerQuestion) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        })
    );

    draft.setFromEditor({ doc, isTextEmpty: false, text: "hello" });
    draft.add([png("sent.png")]);

    const pending = draft.send(submit);

    // The reader can type the next question while this one is in flight.
    expect(draft.getState()).toMatchObject({
      files: [],
      isEmpty: true,
      text: "",
    });

    await vi.waitFor(() => {
      expect(submit).toHaveBeenCalledOnce();
    });
    expect(submit).toHaveBeenCalledWith({
      files: [
        {
          filename: "sent.png",
          mediaType: "image/png",
          type: "file",
          url: "data:image/png;base64,3",
        },
      ],
      text: "hello",
    });

    resolveSubmit();
    await pending;

    expect(revoked).toStrictEqual(created);
  });

  test("keeps the text typed while the send is in flight", async () => {
    const { draft } = createHarness();
    let resolveSubmit!: () => void;
    const submit = vi.fn<(question: ComposerQuestion) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        })
    );

    draft.setFromEditor({ doc, isTextEmpty: false, text: "first" });
    const pending = draft.send(submit);

    draft.setFromEditor({ doc, isTextEmpty: false, text: "next question" });

    await vi.waitFor(() => {
      expect(submit).toHaveBeenCalledOnce();
    });
    resolveSubmit();
    await pending;

    expect(draft.getState().text).toBe("next question");
  });

  test("restores the Draft on failure while nothing has replaced it", async () => {
    const { draft, revoked } = createHarness();
    const editor = createEditor();
    draft.setEditor(editor.port);

    draft.setFromEditor({ doc, isTextEmpty: false, text: "will fail" });
    draft.add([png("retried.png")]);
    const held = draft.getState().files.map((file) => file.url);

    await draft.send(() => Promise.reject(new Error("boom")));

    expect(editor.cleared).toHaveLength(1);
    expect(editor.written).toStrictEqual([{ doc, text: "will fail" }]);
    expect(draft.getState().text).toBe("will fail");
    expect(draft.getState().files.map((file) => file.url)).toStrictEqual(held);
    expect(revoked).toStrictEqual([]);
  });

  test("does not overwrite a Draft the reader refilled, and disposes the failed files", async () => {
    const { draft, revoked } = createHarness();
    draft.setFromEditor({ doc, isTextEmpty: false, text: "first" });
    draft.add([png("old.png")]);
    const [old] = draft.getState().files;

    const pending = draft.send(() => Promise.reject(new Error("boom")));
    draft.setFromEditor({
      doc: null,
      isTextEmpty: false,
      text: "already typing",
    });
    await pending;

    expect(draft.getState()).toMatchObject({
      files: [],
      text: "already typing",
    });
    expect(revoked).toStrictEqual([old?.url]);
  });

  test("keeps the object URL when the bytes will not read, so the file still sends", async () => {
    const { created, draft } = createHarness({ readAsDataUrl: () => null });
    const submit = vi.fn<(question: ComposerQuestion) => void>();

    draft.add([png("unreadable.png")]);
    await draft.send(submit);

    expect(submit).toHaveBeenCalledWith({
      files: [
        {
          filename: "unreadable.png",
          mediaType: "image/png",
          type: "file",
          url: created[0],
        },
      ],
      text: "",
    });
  });

  test("sends an empty payload when the Draft holds nothing", async () => {
    const { draft } = createHarness();
    const submit = vi.fn<(question: ComposerQuestion) => void>();

    await draft.send(submit);

    expect(submit).toHaveBeenCalledWith({ files: [], text: "" });
  });
});
