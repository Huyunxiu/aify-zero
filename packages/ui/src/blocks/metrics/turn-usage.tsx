import {
  completedAssistantSteps,
  totalTokensOf,
} from "@workspace/agent-client";
import type { AgentAssistantTurn, AgentToolSet } from "@workspace/agent-client";
import { CoinsIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/popover";
import {
  formatCompactTokenCount,
  PerformanceRows,
  TokenUsageRows,
} from "./metrics-breakdown";

/**
 * The facts a Turn Popover names above its numbers.
 *
 * The model and the step count give the total a scale: the same number means
 * one call or five. A hydrated turn may hold no step, so its header is the
 * authority. A turn saved before the header held performance names what it
 * still has.
 */
const TurnUsageHeader = ({
  model,
  stepCount,
}: {
  model?: string;
  stepCount: number;
}) => {
  const { t } = useTranslation();

  if (model === undefined && stepCount <= 1) {
    return null;
  }

  return (
    <div className="flex items-baseline justify-between gap-2">
      {model === undefined ? null : (
        <span className="truncate font-medium text-xs">{model}</span>
      )}
      {stepCount > 1 && (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          {t("metrics.turn.steps", { count: stepCount })}
        </span>
      )}
    </div>
  );
};

/**
 * The body of a Turn Popover.
 *
 * The same block draws a live turn and a reloaded one: the numbers come from
 * the turn header, so a turn whose steps were never hydrated still reports its
 * total, its model, and its count. A turn saved before the header held
 * performance draws the token rows and no time section, never a placeholder.
 * @param turn - one settled Assistant Turn with a usage.
 */
export const TurnUsagePanel = ({
  onViewTrace,
  turn,
}: {
  onViewTrace?: () => void;
  turn: AgentAssistantTurn<AgentToolSet>;
}) => {
  const { t } = useTranslation();
  const { performance, usage } = turn;
  const steps = completedAssistantSteps(turn);

  return (
    <div className="flex flex-col gap-2.5">
      <TurnUsageHeader
        model={performance?.model ?? steps.at(-1)?.request.model}
        stepCount={performance?.stepCount ?? steps.length}
      />
      <TokenUsageRows usage={usage} />
      {performance === undefined ? null : (
        <>
          <div className="border-t" />
          <PerformanceRows
            activeDurationMs={performance.activeDurationMs}
            durationMs={performance.durationMs}
            modelTimeMs={performance.modelTimeMs}
            outputTokensPerSecond={performance.outputTokensPerSecond}
            timeToFirstOutputMs={performance.timeToFirstOutputMs}
            toolTimeMs={performance.toolTimeMs}
            toolWallTimeMs={performance.toolWallTimeMs}
            waitTimeMs={performance.waitTimeMs}
          />
        </>
      )}
      {onViewTrace === undefined ? null : (
        <>
          <div className="border-t" />
          <Button
            className="h-7 w-full justify-center text-xs"
            onClick={onViewTrace}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("metrics.turn.viewInTrace")}
          </Button>
        </>
      )}
    </div>
  );
};

/**
 * The quiet token count of one settled Assistant Turn, and its Popover.
 *
 * The button sits beside Copy and Fork, and the Popover is controlled by the
 * action row: the row must stay visible while the pointer is inside it.
 */
export const TurnUsagePopover = ({
  onOpenChange,
  onViewTrace,
  open,
  turn,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onViewTrace?: (turnId: string) => void;
  turn: AgentAssistantTurn<AgentToolSet>;
}) => {
  const { t } = useTranslation();
  const { usage } = turn;

  if (usage === undefined) {
    return null;
  }

  const totalTokens = totalTokensOf(usage);

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("metrics.turn.label")}
            className="gap-1 px-1.5 text-muted-foreground text-xs"
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <CoinsIcon className="size-3.5" />
        {totalTokens === undefined ? null : (
          <span className="tabular-nums">
            {formatCompactTokenCount(totalTokens)}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <PopoverTitle className="sr-only">
          {t("metrics.turn.label")}
        </PopoverTitle>
        <TurnUsagePanel
          {...(onViewTrace === undefined
            ? {}
            : {
                onViewTrace: () => {
                  onOpenChange(false);
                  onViewTrace(turn.id);
                },
              })}
          turn={turn}
        />
      </PopoverContent>
    </Popover>
  );
};
