/**
 * How an attachment reads once a model may not see it.
 *
 * Two places need the same sentence: the size pruner caps an old tool result, and
 * the input gate hides an image from a route that cannot take one. Both must say
 * what the reader no longer has and how to get it back, so the text lives here.
 *
 * @module
 */

/** The one-line stand-in for an attachment, with the path a re-read needs. */
export function attachmentStubText(
  name: string | undefined,
  mediaType: string
): string {
  const label = name ?? "attachment";
  return `[Attached file ${label} (${mediaType}); read it again with read-file if you need it]`;
}

/** The stand-in for an attachment whose media kind this route cannot accept. */
export function unseenMediaText(
  name: string | undefined,
  mediaType: string
): string {
  const label = name ?? "attachment";
  if (mediaType.startsWith("image/")) {
    return `[Attached file ${label} (${mediaType}). This model cannot see images; you did not see its content.]`;
  }
  const kind =
    mediaType === "application/pdf"
      ? "PDF"
      : (mediaType.split("/")[0] ?? "binary");
  return `[Attached file ${label} (${mediaType}). This model cannot read ${kind} input; you did not see its content.]`;
}
