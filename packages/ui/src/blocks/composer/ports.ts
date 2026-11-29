import type { ComposerDraftPorts } from "../../lib/composer-draft";

const readAsDataUrl = async (blob: Blob): Promise<string | null> =>
  await new Promise((resolve) => {
    const reader = new FileReader();
    // `loadend` runs after both a good read and a failed one; a failed read
    // leaves `result` empty, which the Draft reads as "keep the object URL".
    reader.addEventListener("loadend", () => {
      resolve(typeof reader.result === "string" ? reader.result : null);
    });
    reader.readAsDataURL(blob);
  });

/** The browser side of the two ports a Draft needs. */
export const browserDraftPorts: ComposerDraftPorts = {
  createObjectUrl: (blob) => URL.createObjectURL(blob),
  readAsDataUrl,
  revokeObjectUrl: (url) => URL.revokeObjectURL(url),
};
