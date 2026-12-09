import { TIMER_STEP_SOURCE } from "@workspace/agent-client";
import type { AgentUserTurn } from "@workspace/agent-client";

import { generateStepId, generateTurnId } from "../utils/id-util";
import type { FiredTimer, Timer } from "./types";

/** 一条定时器到点的通知正文；和完成通知一样自带来源，模型不必猜是谁在说话。 */
export type TimerNotice = {
  /** 投给模型的正文。 */
  text: string;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const plural = (count: number, unit: string): string =>
  count === 1 ? `1 ${unit}` : `${count} ${unit}s`;

/**
 * 把一段时长写成给人看的说法。
 *
 * 它的用途只有一个：让模型判断这次跟进还成不成立。「三天前设的」和「五分钟
 * 前设的」是两件不同的事，而时间戳本身不会说话。
 * @param elapsedMs - 已经过去的毫秒数。
 * @returns 例如 `12 minutes`、`1 hour`、`3 days`。
 */
export const formatAge = (elapsedMs: number): string => {
  const elapsed = Math.max(0, elapsedMs);

  if (elapsed < MINUTE_MS) {
    return "less than a minute";
  }
  if (elapsed < HOUR_MS) {
    return plural(Math.floor(elapsed / MINUTE_MS), "minute");
  }
  if (elapsed < DAY_MS) {
    return plural(Math.floor(elapsed / HOUR_MS), "hour");
  }

  return plural(Math.floor(elapsed / DAY_MS), "day");
};

/** 去掉结尾的句号，免得正文出现两个连着的句号。 */
const trimPeriod = (text: string): string => text.trim().replace(/\.+$/, "");

/** The body of one follow-up firing. */
const followUpText = (timer: Timer, firedAt: number): string =>
  `timer ${timer.id} fired. You set it ${formatAge(
    firedAt - timer.createdAt
  )} ago: ${trimPeriod(timer.note)}. Continue the work it was set for.`;

/**
 * Build one firing notice.
 *
 * The body says for itself that no person wrote it: the `source` mark on the step
 * is not enough, because the model reads text.
 * @param fired - The timer that fired, with the instant it was treated as due.
 * @returns The notice body.
 */
export const composeTimerNotice = (fired: FiredTimer): TimerNotice => ({
  text: followUpText(fired, fired.firedAt),
});

/**
 * 把一条到点的定时器组成交给收件箱的 user 回合。
 *
 * 形状和用户消息、完成通知一致：模型不需要第二种消息形状。step 上带
 * `source`，界面和「用户插话」判定据此知道它不是用户输入。
 * @param fired - 到点的那一条，连同它被认定到点的时刻。
 * @returns 写进收件箱的回合。
 */
export const composeTimerTurn = (fired: FiredTimer): AgentUserTurn => {
  const { firedAt } = fired;
  const { text } = composeTimerNotice(fired);

  return {
    id: generateTurnId(),
    type: "user",
    createdAt: firedAt,
    status: "done",
    content: [
      {
        id: generateStepId(),
        type: "user",
        createdAt: firedAt,
        status: "done",
        source: TIMER_STEP_SOURCE,
        content: [{ type: "text", text, createdAt: firedAt }],
      },
    ],
  };
};
