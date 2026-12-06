/**
 * Reads the stored bodies of one Step Request for the Context Breakdown.
 *
 * A Step Request keeps only digests; the bodies sit beside the session by
 * content. The reader is strict: a body that is missing or does not hash to its
 * digest makes the whole breakdown unavailable. The caller then draws the plain
 * occupancy bar, which is still true, instead of a list built from guesses.
 *
 * @module
 */

import type { StepRequest } from "@workspace/agent-client";

import { readRequestObject } from "../requests/store";
import type { ContextBreakdownSection } from "./compute";

/** The bodies one Step Request names. */
export type StepRequestBodies = {
  prompt: string;
  sections: ContextBreakdownSection[];
  declaredToolsJson: string;
};

/**
 * Read the prompt, sections, and tool list of one Step Request.
 *
 * A request built without bodies — a compaction marker or a fixture — has an
 * empty digest, and it answers `null` the same way a missing body does.
 * @param sessionDir - the directory of the session that owns the request.
 * @param request - the request facts a step recorded.
 * @returns the bodies, or null when any of them cannot be read.
 */
export async function readStepRequestBodies(
  sessionDir: string,
  request: StepRequest
): Promise<StepRequestBodies | null> {
  if (request.prompt.sha256.length === 0) {
    return null;
  }

  try {
    const prompt = await readRequestObject(sessionDir, request.prompt.sha256);
    const declaredToolsJson = await readRequestObject(
      sessionDir,
      request.tools.sha256
    );

    const sections: ContextBreakdownSection[] = [];
    for (const section of request.sections) {
      if (section.sha256.length === 0) {
        continue;
      }
      sections.push({
        id: section.id,
        text: await readRequestObject(sessionDir, section.sha256),
      });
    }

    return { prompt, sections, declaredToolsJson };
  } catch {
    return null;
  }
}
