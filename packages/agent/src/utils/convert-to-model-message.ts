import type {
  ToolSet,
  AssistantContent,
  ModelMessage,
  ToolResultPart,
  ToolApprovalResponse,
  UserContent,
} from "@ai-sdk/provider-utils";
import {
  getToolName,
  isAgentCustomContentPart,
  isAgentExtensionPart,
  isAgentFilePart,
  isAgentReasoningPart,
  isAgentRetryPart,
  isAgentTextPart,
  isAgentToolPart,
} from "@workspace/agent-client";
import type {
  AgentAssistantTurn,
  AgentPart,
  AgentStep,
  AgentToolPart,
  AgentTurn,
  AgentUserPart,
  AgentUserTurn,
} from "@workspace/agent-client";
import { createToolModelOutput } from "ai/internal";

import { TOOL_DENIED_TEXT } from "../hooks-manager";
import { getOwn } from "./get-own";

/**
 * Appends hidden Plugin Hook `additional_context` to a model tool-result output
 * without mutating the persisted structured `ToolOutput`.
 *
 * Shared by live `executeToolCalls` and replay `convertToModelMessages` so both
 * paths produce byte-identical model history.
 */
export function appendModelContextToToolOutput(
  output: ToolResultPart["output"],
  modelContext?: string
): ToolResultPart["output"] {
  if (!modelContext) {
    return output;
  }

  switch (output.type) {
    case "text": {
      return {
        type: "text",
        value:
          output.value.length > 0
            ? `${output.value}\n\n${modelContext}`
            : modelContext,
      };
    }
    case "error-text": {
      return {
        type: "error-text",
        value:
          output.value.length > 0
            ? `${output.value}\n\n${modelContext}`
            : modelContext,
      };
    }
    case "json": {
      return {
        type: "content",
        value: [
          { type: "text", text: JSON.stringify(output.value) },
          { type: "text", text: modelContext },
        ],
      };
    }
    case "error-json": {
      return {
        type: "error-text",
        value: `${JSON.stringify(output.value)}\n\n${modelContext}`,
      };
    }
    case "content": {
      return {
        type: "content",
        value: [...output.value, { type: "text", text: modelContext }],
      };
    }
    case "execution-denied": {
      return {
        type: "execution-denied",
        reason: output.reason
          ? `${output.reason}\n\n${modelContext}`
          : modelContext,
      };
    }
    default: {
      return output;
    }
  }
}

type UserContentParts = Exclude<UserContent, string>;

/**
 * 把用户侧 parts 转成模型消息内容。
 *
 * user turn 和 steering step 共用这一套转换：两者在模型看来都是 user 消息，
 * 区别只在持久化位置上——前者是独立 turn，后者是当前 assistant turn 里的
 * 一个步骤。
 */
function userPartsToModelContent(parts: AgentUserPart[]): UserContentParts {
  const content: UserContentParts = [];

  for (const part of parts) {
    // Extension parts are strictly UI/bookkeeping metadata and never enter model history.
    if (isAgentExtensionPart(part)) {
      continue;
    }
    if (isAgentTextPart(part)) {
      content.push({
        type: "text",
        text: part.text,
        ...(part.providerMetadata
          ? { providerOptions: part.providerMetadata }
          : {}),
      });
    } else if (isAgentFilePart(part)) {
      content.push({
        type: "file",
        mediaType: part.mediaType,
        filename: part.filename,
        data: part.providerReference
          ? { type: "reference", reference: part.providerReference }
          : { type: "url", url: new URL(part.url) },
        ...(part.providerMetadata
          ? { providerOptions: part.providerMetadata }
          : {}),
      });
    }
  }

  return content;
}

/**
 * 把已存储的 turns 转成模型消息，但不应用压缩标记。
 *
 * 需要模型侧历史（压缩标记会把累计器重置）的调用方必须改用 `projectHistory`；
 * 这里是它依赖的原始转换器，会完全跳过 compaction turn，因此不会产出只应用了
 * 一半的历史。
 */
export async function convertAgentTurnToModalMessage<TOOLS extends ToolSet>(
  turns: AgentTurn<TOOLS>[]
): Promise<ModelMessage[]> {
  return await convertToModelMessages<TOOLS>(turns);
}

/**
 * 把单个 step 转成它贡献的模型消息。
 *
 * step 是压缩切点可能落在的单位，所以投影需要逐步转换。这里复用 turn 转换器，
 * 而不是重写一遍工具/审批处理。
 */
export async function convertStepToModelMessages<TOOLS extends ToolSet>(
  step: AgentStep<TOOLS>,
  options?: { tools?: ToolSet }
): Promise<ModelMessage[]> {
  if (step.type === "assistant") {
    const turn: AgentAssistantTurn<TOOLS> = {
      id: `step:${step.id}`,
      type: "assistant",
      createdAt: step.createdAt,
      status: "done",
      content: [step],
    };
    return await convertToModelMessages<TOOLS>([turn], options);
  }

  if (step.type === "user") {
    const turn: AgentUserTurn = {
      id: `step:${step.id}`,
      type: "user",
      createdAt: step.createdAt,
      status: "done",
      content: [step],
    };
    return await convertToModelMessages<TOOLS>([turn], options);
  }

  // steering step 属于 assistant turn，但模型看到的是一条 user 消息。
  if (step.type === "steering") {
    const content = userPartsToModelContent(step.content);
    if (content.length === 0) {
      return [];
    }
    return [
      {
        role: "user",
        content,
      },
    ];
  }

  return [];
}

/**
 * Converts an array of UI messages from useChat into an array of ModelMessages that can be used
 * with the AI functions (e.g. `streamText`, `generateText`).
 *
 * @param turns - The UI messages to convert.
 * @param options.tools - The tools to use.
 * @param options.ignoreIncompleteToolCalls - Whether to ignore incomplete tool calls. Default is `false`.
 * @param options.convertDataPart - Optional function to convert data parts to text or file model message parts. Returns `undefined` if the part should be ignored.
 *
 * @returns An array of ModelMessages.
 */
export async function convertToModelMessages<TOOLS extends ToolSet>(
  turns: AgentTurn<TOOLS>[],
  options?: {
    tools?: ToolSet;
  }
): Promise<ModelMessage[]> {
  const modelMessages: ModelMessage[] = [];

  for (const turn of turns) {
    switch (turn.type) {
      case "user": {
        const content = userPartsToModelContent(
          turn.content.flatMap((step) => step.content)
        );
        for (const step of turn.content) {
          if (step.modelContext) {
            content.push({ type: "text", text: step.modelContext });
          }
        }
        if (content.length > 0) {
          modelMessages.push({
            role: "user",
            content,
          });
        }
        break;
      }
      case "compaction": {
        // compaction turn 是标记而不是对话；投影会在调用这个转换器之前消费它的
        // step。
        break;
      }
      case "assistant": {
        if (turn.content.length) {
          let block: AgentPart<TOOLS>[] = [];

          // oxlint-disable-next-line no-inner-declarations
          async function processBlock() {
            if (block.length === 0) {
              return;
            }

            const content: AssistantContent = [];

            for (const part of block) {
              if (isAgentRetryPart(part) || isAgentExtensionPart(part)) {
                continue;
              }

              if (isAgentTextPart(part)) {
                content.push({
                  type: "text" as const,
                  text: part.text,
                  ...(part.providerMetadata
                    ? { providerOptions: part.providerMetadata }
                    : {}),
                });
              } else if (isAgentCustomContentPart(part)) {
                content.push({
                  type: "custom" as const,
                  kind: part.kind,
                  ...(part.providerMetadata
                    ? { providerOptions: part.providerMetadata }
                    : {}),
                });
              } else if (isAgentFilePart(part)) {
                content.push({
                  type: "file" as const,
                  mediaType: part.mediaType,
                  filename: part.filename,
                  data: part.providerReference
                    ? {
                        type: "reference" as const,
                        reference: part.providerReference,
                      }
                    : { type: "url" as const, url: new URL(part.url) },
                  ...(part.providerMetadata
                    ? { providerOptions: part.providerMetadata }
                    : {}),
                });
              } else if (isAgentReasoningPart(part)) {
                content.push({
                  type: "reasoning" as const,
                  text: part.text,
                  providerOptions: part.providerMetadata,
                });
              } else if (isAgentToolPart(part)) {
                const toolName = getToolName(part);

                if (part.state !== "input-streaming") {
                  const callProviderMetadata =
                    part.callProviderMetadata ??
                    (part.state === "output-error"
                      ? part.resultProviderMetadata
                      : undefined);

                  content.push({
                    type: "tool-call" as const,
                    toolCallId: part.toolCallId,
                    toolName,
                    input: part.input,
                    providerExecuted: part.providerExecuted,
                    ...(callProviderMetadata
                      ? { providerOptions: callProviderMetadata }
                      : {}),
                  });

                  if (part.approval) {
                    content.push({
                      type: "tool-approval-request" as const,
                      approvalId: part.approval.id,
                      toolCallId: part.toolCallId,
                      isAutomatic: part.approval.isAutomatic,
                      ...(part.approval.requestReason
                        ? { reason: part.approval.requestReason }
                        : {}),
                      ...(Object.hasOwn(part.approval, "inputSchemaInput")
                        ? {
                            inputSchemaInput: part.approval.inputSchemaInput,
                          }
                        : {}),
                      ...(part.approval.signature
                        ? { signature: part.approval.signature }
                        : {}),
                    });
                  }

                  if (
                    part.providerExecuted === true &&
                    part.state !== "approval-responded" &&
                    (part.state === "output-available" ||
                      part.state === "output-error")
                  ) {
                    const resultProviderMetadata =
                      part.resultProviderMetadata ?? part.callProviderMetadata;

                    content.push({
                      type: "tool-result",
                      toolCallId: part.toolCallId,
                      toolName,
                      output: await createToolModelOutput({
                        toolCallId: part.toolCallId,
                        input: part.input,
                        output:
                          part.state === "output-error"
                            ? part.errorText
                            : part.output,
                        tool: getOwn(options?.tools, toolName),
                        errorMode:
                          part.state === "output-error" ? "json" : "none",
                      }),
                      ...(resultProviderMetadata
                        ? { providerOptions: resultProviderMetadata }
                        : {}),
                    });
                  }
                }
              } else {
                console.warn(
                  `convertToModelMessages#Unsupported part: ${JSON.stringify(part)}`
                );
              }
            }

            if (content.length > 0) {
              modelMessages.push({
                role: "assistant",
                content,
              });
            }

            // check if there are tool invocations with results in the block
            // Include non-provider-executed tools, OR provider-executed tools with approval responses
            const toolParts = block.filter(
              (part) =>
                isAgentToolPart(part) &&
                (part.providerExecuted !== true || part.approval?.approved)
            ) as AgentToolPart[];

            // tool message with tool results
            if (toolParts.length > 0) {
              const innerContent: (ToolResultPart | ToolApprovalResponse)[] =
                [];
              for (const toolPart of toolParts) {
                // add approval response for approved tool calls:
                if (toolPart.approval?.approved) {
                  innerContent.push({
                    type: "tool-approval-response" as const,
                    approvalId: toolPart.approval.id,
                    approved: toolPart.approval.approved,
                    reason: toolPart.approval.reason,
                    providerExecuted: toolPart.providerExecuted,
                  });
                }

                // add synthetic execution-denied result for denied tool approvals
                if (
                  toolPart.state === "approval-responded" &&
                  !toolPart.approval?.approved
                ) {
                  innerContent.push({
                    type: "tool-result",
                    toolCallId: toolPart.toolCallId,
                    toolName: getToolName(toolPart),
                    output: appendModelContextToToolOutput(
                      {
                        type: "execution-denied" as const,
                        reason: toolPart.approval.reason,
                      },
                      toolPart.modelContext
                    ),
                    ...(toolPart.callProviderMetadata
                      ? { providerOptions: toolPart.callProviderMetadata }
                      : {}),
                  });
                }

                // For provider-executed tools, the tool result is already in the
                // assistant content. Skip adding to tool message to avoid duplicates
                // (which would create orphaned function_call_output entries).
                if (toolPart.providerExecuted === true) {
                  continue;
                }

                switch (toolPart.state) {
                  case "output-denied": {
                    innerContent.push({
                      type: "tool-result",
                      toolCallId: toolPart.toolCallId,
                      toolName: getToolName(toolPart),
                      output: appendModelContextToToolOutput(
                        {
                          type: "error-text" as const,
                          value:
                            toolPart.errorText ??
                            toolPart.approval?.reason ??
                            TOOL_DENIED_TEXT,
                        },
                        toolPart.modelContext
                      ),
                      ...(toolPart.callProviderMetadata
                        ? { providerOptions: toolPart.callProviderMetadata }
                        : {}),
                    });
                    break;
                  }

                  case "output-error":
                  case "output-available": {
                    const toolName = getToolName(toolPart);
                    innerContent.push({
                      type: "tool-result",
                      toolCallId: toolPart.toolCallId,
                      toolName,
                      output: appendModelContextToToolOutput(
                        await createToolModelOutput({
                          toolCallId: toolPart.toolCallId,
                          input: toolPart.input,
                          output:
                            toolPart.state === "output-error"
                              ? toolPart.errorText
                              : toolPart.output,
                          tool: getOwn(options?.tools, toolName),
                          errorMode:
                            toolPart.state === "output-error" ? "text" : "none",
                        }),
                        toolPart.modelContext
                      ),
                      ...(toolPart.callProviderMetadata
                        ? { providerOptions: toolPart.callProviderMetadata }
                        : {}),
                    });
                    break;
                  }
                  case "approval-requested": {
                    break;
                  }
                  case "approval-responded": {
                    break;
                  }
                  case "input-available": {
                    break;
                  }
                  case "input-streaming": {
                    break;
                  }
                  default: {
                    break;
                  }
                }
              }

              if (innerContent.length > 0) {
                modelMessages.push({
                  role: "tool",
                  content: innerContent,
                });
              }
            }

            // updates for next block
            block = [];
          }

          for (const step of turn.content) {
            // steering step 是回合中插入的用户消息：先把当前 assistant block
            // 和工具结果冲掉，再按原位置放一条 user 消息。
            if (step.type === "steering") {
              await processBlock();
              const content = userPartsToModelContent(step.content);
              if (content.length > 0) {
                modelMessages.push({
                  role: "user",
                  content,
                });
              }
              continue;
            }

            // 压缩 step 和标题 step 都不是 assistant 内容。
            if (step.type !== "assistant") {
              continue;
            }

            // 失败的一步不是历史：模型没有说完，记录里也没有它的行。它的文字
            // 留在屏幕上，但不该被当成模型说过的话。
            if (step.status === "error") {
              continue;
            }
            for (const part of step.content) {
              // A call that reported part-way through — a `task` call does, so
              // a client can follow the subagent it started — has no result
              // yet, and a tool call handed to the model without one is a
              // broken turn. The part is dropped whole, call and result both:
              // the turn it sits in is still running, and the model reads it
              // once it has finished.
              //
              // Read off the state, the way the SDK reads it: a call that ended
              // in `output-error` after reporting is finished, and keeps its
              // flag from the report it made. What it has to say then is the
              // failure, and the model is told about it.
              if (
                isAgentToolPart(part) &&
                part.state === "output-available" &&
                part.preliminary
              ) {
                continue;
              }
              if (
                isAgentTextPart(part) ||
                isAgentCustomContentPart(part) ||
                isAgentReasoningPart(part) ||
                isAgentFilePart(part) ||
                isAgentToolPart(part)
              ) {
                block.push(part);
              }
            }
            await processBlock();
          }

          break;
        }

        break;
      }
      default: {
        break;
      }
    }
  }

  return modelMessages;
}
