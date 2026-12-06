/**
 * The input facts of one model call, stored once by digest.
 *
 * A step records what the model was given, not only what it answered: the model,
 * the effort, the Approval Policy in force, and a digest of the prompt and the
 * tool list. The bodies are written beside the session under `requests/`, named
 * by their digest, so two calls with the same prompt share one object and a
 * reader can always find the bytes behind a digest.
 *
 * The directory is separate from `attachments/`: an attachment is bytes a tool
 * produced, and this is the exact text a request carried.
 *
 * @module
 */

import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import type { ApprovalPolicy, StepRequest } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { asSchema } from "ai";
import type { ToolSet } from "ai";

import type { InstructionsSection } from "../extensions/types";

/** The directory that holds one session's request bodies. */
function requestDir(sessionDir: string): string {
  return join(sessionDir, "requests");
}

/** The object path for one digest. */
function requestPath(sessionDir: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) {
    throw new Error(`request: "${sha256}" is not a digest`);
  }
  return join(requestDir(sessionDir), sha256);
}

/** The digest of one text, as a lowercase hex string. */
export function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Store one body and return its digest and size.
 *
 * The digest names the bytes, so a second write of the same text finds the
 * object and leaves it alone. A rename publishes the object, so a reader never
 * sees a partial file.
 * @param sessionDir - the owning session's private directory.
 * @param text - the body to store.
 * @returns the digest and its size in bytes.
 */
export async function saveRequestObject(
  sessionDir: string,
  text: string
): Promise<{ sha256: string; bytes: number }> {
  const bytes = Buffer.byteLength(text, "utf-8");
  const sha256 = digestOf(text);
  const dir = requestDir(sessionDir);
  await mkdir(dir, { recursive: true });

  const target = requestPath(sessionDir, sha256);
  if (
    await stat(target).then(
      (info) => info.isFile(),
      () => false
    )
  ) {
    return { sha256, bytes };
  }

  // The digest names the body, so two steps in one millisecond with the same
  // text ask for the same target. The suffix keeps their temporary files apart;
  // without it the second write fails with EEXIST.
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, target);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      // The temporary name may already be gone; the write failure is the news.
    }
    throw error;
  }

  return { sha256, bytes };
}

/**
 * Read the body one digest names, and check that it still hashes to it.
 * @param sessionDir - the owning session's private directory.
 * @param sha256 - the digest recorded on a request.
 * @returns the stored text.
 */
export async function readRequestObject(
  sessionDir: string,
  sha256: string
): Promise<string> {
  const text = await readFile(requestPath(sessionDir, sha256), "utf-8");
  if (digestOf(text) !== sha256) {
    throw new Error(`request "${sha256}" does not match its stored bytes`);
  }

  return text;
}

/**
 * The tool list as the model sees it, as one stable JSON document.
 *
 * Names are sorted, so the same set of tools gives the same bytes whatever the
 * order they were registered in. Each entry keeps the description and the JSON
 * Schema that the provider receives: a reader can answer "why did it not call
 * that tool" from this document alone.
 * @param tools - the tools declared on the step.
 * @returns the JSON text of the tool list.
 */
export async function serializeDeclaredTools(tools: ToolSet): Promise<string> {
  const entries = [];
  for (const name of Object.keys(tools).toSorted()) {
    const tool = tools[name];
    if (!tool) {
      continue;
    }
    const schema =
      tool.inputSchema === undefined ? undefined : asSchema(tool.inputSchema);
    entries.push({
      name,
      description: tool.description ?? "",
      inputSchema:
        schema === undefined ? null : await Promise.resolve(schema.jsonSchema),
    });
  }

  return JSON.stringify(entries, null, 2);
}

/** What a caller knows when it is about to call the model. */
export type StepRequestFacts = {
  sessionDir: string;
  model: ModelRef;
  effort?: ModelEffort;
  approvalPolicy: ApprovalPolicy;
  /** The system prompt exactly as the call sends it. */
  instructions: string;
  /** The sections that make up the prompt, in the order they render. */
  sections: readonly InstructionsSection[];
  /** The tools this step declares to the model. */
  tools: ToolSet;
};

/**
 * Build the request facts of one call and store their bodies.
 *
 * The prompt is the text the call sends, not a rendering of the sections: a
 * reader compares two steps by the digest of what the model actually saw.
 * @param facts - the model, the policy, and the text of this call.
 * @returns the request a step records.
 */
export async function buildStepRequest(
  facts: StepRequestFacts
): Promise<StepRequest> {
  const prompt = await saveRequestObject(facts.sessionDir, facts.instructions);

  const sections = [];
  for (const section of facts.sections) {
    const text = section.render();
    if (text.length === 0) {
      continue;
    }
    const stored = await saveRequestObject(facts.sessionDir, text);
    sections.push({
      id: section.id,
      priority: section.priority ?? 0,
      sha256: stored.sha256,
    });
  }

  const tools = await saveRequestObject(
    facts.sessionDir,
    await serializeDeclaredTools(facts.tools)
  );

  return {
    model: facts.model.modelId,
    ...(facts.model.providerId ? { providerId: facts.model.providerId } : {}),
    ...(facts.effort === undefined ? {} : { effort: facts.effort }),
    approvalPolicy: facts.approvalPolicy,
    prompt,
    sections,
    tools,
  };
}
