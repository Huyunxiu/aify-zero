/**
 * The raw output of one `Job`, drawn as a terminal would draw it.
 *
 * The pane follows the end while the reader is at the end. When the reader
 * scrolls up to read, it stops following: new chunks do not move what is being
 * read, and the pane follows again once the reader scrolls back down. Live data
 * must not animate, so the pane fades nothing and slides nothing.
 *
 * The input comes first, then the output, as two washes: the command the job
 * runs, and what it wrote. Neither carries a border, because the row above
 * already separates the job from the rest of the list.
 */
import type { BackgroundJobItem, JobChannel } from "@workspace/agent-client";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import { Spinner } from "../../components/spinner";
import { cn } from "../../lib/utils";
import { formatBytes } from "./format";
import { useJobOutput } from "./use-job-output";
import type { OpenJobOutput } from "./use-job-output";

const CHANNEL_CLASS: Record<JobChannel, string> = {
  log: "text-muted-foreground",
  stderr: "text-destructive",
  stdout: "text-foreground",
};

/** How close to the end counts as "following the end". */
const PIN_THRESHOLD_PX = 24;

export type JobOutputPaneProps = {
  readonly job: BackgroundJobItem;
  /** Opens the output stream; the pane closes it when it unmounts. */
  readonly open: OpenJobOutput;
  readonly className?: string;
  /** The tallest the reading area grows before it scrolls. */
  readonly maxHeightClassName?: string;
};

export function JobOutputPane({
  className,
  job,
  maxHeightClassName = "max-h-52",
  open,
}: JobOutputPaneProps) {
  const { t } = useTranslation();
  const output = useJobOutput(open, job);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = React.useState(true);

  React.useLayoutEffect(() => {
    const element = scrollRef.current;

    if (element === null || !pinned) {
      return;
    }

    element.scrollTop = element.scrollHeight;
  }, [output.chunks.length, pinned]);

  const handleScroll = (): void => {
    const element = scrollRef.current;

    if (element === null) {
      return;
    }

    setPinned(
      element.scrollHeight - element.scrollTop - element.clientHeight <
        PIN_THRESHOLD_PX
    );
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {job.command === undefined ? null : (
        <div className="overflow-hidden rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-words whitespace-pre-wrap">
          {job.command}
        </div>
      )}
      <div className="min-w-0 overflow-hidden rounded-md bg-muted/35">
        <section
          aria-label={t("backgroundActivity.job.output")}
          className={`overflow-y-auto overscroll-contain px-2 py-2 ${maxHeightClassName}`}
          onScroll={handleScroll}
          ref={scrollRef}
        >
          {output.lossy ? (
            <p className="mb-1 text-muted-foreground text-xs">
              {t("backgroundActivity.job.lostSource")}
            </p>
          ) : null}
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
            {output.chunks.map((chunk, index) => (
              <React.Fragment key={`${chunk.at}:${index}`}>
                {chunk.gapBefore ? (
                  <span className="text-muted-foreground/70">
                    {t("backgroundActivity.job.lostChunk")}
                  </span>
                ) : null}
                <span className={CHANNEL_CLASS[chunk.channel ?? "stdout"]}>
                  {chunk.text}
                </span>
              </React.Fragment>
            ))}
          </pre>
          {output.chunks.length === 0 &&
          !output.done &&
          output.error === undefined ? (
            <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
              <Spinner className="size-3" />
              <span>{t("backgroundActivity.job.waiting")}</span>
            </p>
          ) : null}
          {output.done && output.chunks.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {t("backgroundActivity.job.noOutput")}
            </p>
          ) : null}
          {output.error !== undefined ? (
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-destructive text-xs">
                {t("backgroundActivity.job.failedToRead")}
              </span>
              <Button
                onClick={output.retry}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("backgroundActivity.job.retry")}
              </Button>
            </div>
          ) : null}
        </section>

        {output.spillPaths.length > 0 ? (
          <p className="flex min-w-0 items-baseline gap-x-1.5 overflow-hidden px-2 pt-1 pb-1.5 text-muted-foreground text-xs">
            <span className="shrink-0">
              {t("backgroundActivity.job.spill")}
            </span>
            {output.spillPaths.slice(0, 1).map((path) => (
              <span
                className="w-0 flex-1 truncate font-mono"
                key={path}
                title={path}
              >
                {path}
              </span>
            ))}
            {output.spillPaths.length > 1 ? (
              <span className="shrink-0">+{output.spillPaths.length - 1}</span>
            ) : null}
          </p>
        ) : null}

        {output.result !== undefined && output.result.length > 0 ? (
          <div className="px-2 pt-1 pb-2">
            <p className="text-muted-foreground text-xs">
              {t("backgroundActivity.job.result")}
            </p>
            <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">
              {output.result}
            </pre>
          </div>
        ) : null}

        <p className="sr-only">
          {t("backgroundActivity.job.size", {
            size: formatBytes(job.outputBytes),
          })}
        </p>
      </div>
    </div>
  );
}
