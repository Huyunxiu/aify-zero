import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_BOT_ID,
  deriveAutomationName,
} from "@workspace/agent-client";
import type {
  Automation,
  AutomationOutputMode,
  RecurrenceDraft,
  RecurrenceRule,
} from "@workspace/agent-client";
import * as React from "react";

import {
  nextDueFor,
  PROTOTYPE_BOTS,
  PROTOTYPE_PROJECTS,
  PROTOTYPE_TIME_ZONE,
} from "./prototype-data";
import type { PrototypeAutomation } from "./prototype-data";
import { setPrototypeAutomationSaveHandler } from "./prototype-dialog-fetch";
import { AutomationDialog } from "./prototype-editor-dialog";

type DialogSaveInput = {
  readonly name: string | null;
  readonly prompt: string;
  readonly botId: string;
  readonly projectId: string | null;
  readonly outputMode: AutomationOutputMode;
  readonly recurrence: RecurrenceDraft;
  readonly enabled?: boolean;
};

const dialogBotId = (name: string): string =>
  name === "Aify"
    ? DEFAULT_BOT_ID
    : `bot-${name.toLowerCase().replace(/\s+/gu, "-")}`;

const dialogProjectId = (name: string): string =>
  `project-${name.toLowerCase().replace(/\s+/gu, "-")}`;

const botNameFromId = (id: string): string =>
  PROTOTYPE_BOTS.find((name) => dialogBotId(name) === id) ?? "Aify";

const projectNameFromId = (id: string | null): string | null =>
  id === null
    ? null
    : (PROTOTYPE_PROJECTS.find((name) => dialogProjectId(name) === id) ?? null);

const createDialogQueryClient = (): QueryClient => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  queryClient.setQueryData(["list_bots"], {
    bots: PROTOTYPE_BOTS.map((name) => ({ id: dialogBotId(name), name })),
  });
  queryClient.setQueryData(["list_projects"], {
    projects: PROTOTYPE_PROJECTS.map((name) => ({
      additionalDirs: [],
      id: dialogProjectId(name),
      name,
      primaryDir: `/workspace/${dialogProjectId(name)}`,
    })),
  });
  queryClient.setQueryData(["get_settings"], {
    providers: [
      {
        active: true,
        id: "prototype",
        models: [
          { active: true, id: "prototype-fast", name: "Prototype fast" },
        ],
        name: "Prototype",
      },
    ],
    timeZone: PROTOTYPE_TIME_ZONE,
  });

  return queryClient;
};

const toDialogAutomation = (
  automation: PrototypeAutomation,
  now: number
): Automation => ({
  approvalPolicy: DEFAULT_APPROVAL_POLICY,
  botId: dialogBotId(automation.botName),
  createdAt: now,
  dueAt: automation.dueAt,
  enabled: automation.enabled,
  runGuard: null,
  id: automation.id,
  mergedSessionId: null,
  model: null,
  modelEffort: null,
  name: automation.name,
  outputMode: automation.outputMode,
  projectId:
    automation.projectName === null
      ? null
      : dialogProjectId(automation.projectName),
  prompt: automation.prompt,
  recurrence: automation.recurrence,
  sourceSessionId: automation.sourceSessionId,
  startsAt: null,
  endsAt: null,
  updatedAt: now,
});

const toRecurrenceRule = (
  recurrence: RecurrenceDraft,
  existing: PrototypeAutomation | null
): RecurrenceRule => {
  if (recurrence.type === "interval") {
    return { everySeconds: recurrence.everySeconds, type: "interval" };
  }

  const timeZone =
    recurrence.timeZone ??
    (existing !== null && existing.recurrence.type !== "interval"
      ? existing.recurrence.timeZone
      : PROTOTYPE_TIME_ZONE);

  if (recurrence.type === "hourly") {
    return { minute: recurrence.minute, timeZone, type: "hourly" };
  }

  if (recurrence.type === "weekly") {
    return {
      at: recurrence.at,
      timeZone,
      type: "weekly",
      weekdays: recurrence.weekdays,
    };
  }

  if (recurrence.type === "monthly") {
    return {
      at: recurrence.at,
      day: recurrence.day,
      timeZone,
      type: "monthly",
    };
  }

  return { at: recurrence.at, timeZone, type: "daily" };
};

const toPrototypeAutomation = (
  input: DialogSaveInput,
  existing: PrototypeAutomation | null,
  now: number
): PrototypeAutomation => {
  const recurrence = toRecurrenceRule(input.recurrence, existing);
  const enabled = input.enabled ?? existing?.enabled ?? true;
  const trimmedName = input.name?.trim() ?? "";
  const name =
    trimmedName === "" ? deriveAutomationName(input.prompt) : trimmedName;

  return {
    botName: botNameFromId(input.botId),
    dueAt:
      enabled || existing === null
        ? nextDueFor(recurrence, now)
        : existing.dueAt,
    enabled,
    id: existing?.id ?? `automation-${now}`,
    lastActivity: existing?.lastActivity ?? now,
    name,
    outputMode: input.outputMode,
    projectName: projectNameFromId(input.projectId),
    prompt: input.prompt,
    recurrence,
    sessionCount: existing?.sessionCount ?? 0,
    sourceSessionId: existing?.sourceSessionId ?? null,
    unread: existing?.unread ?? 0,
    waitReview: existing?.waitReview ?? 0,
  };
};

export function PrototypeAutomationDialog({
  automation,
  onClose,
  onSave,
}: {
  readonly automation: PrototypeAutomation | null;
  readonly onClose: () => void;
  readonly onSave: (automation: PrototypeAutomation) => void;
}) {
  const [queryClient] = React.useState(createDialogQueryClient);
  const pendingRef = React.useRef<PrototypeAutomation | null>(null);
  const automationRef = React.useRef(automation);

  automationRef.current = automation;

  React.useEffect(
    () =>
      setPrototypeAutomationSaveHandler(({ input, path }) => {
        const existing =
          path === "/api/rpc/automation/update" ? automationRef.current : null;
        const now = Date.now();
        const saved = toPrototypeAutomation(
          input as DialogSaveInput,
          existing,
          now
        );

        pendingRef.current = saved;

        return toDialogAutomation(saved, now);
      }),
    []
  );

  const dialogAutomation =
    automation === null ? null : toDialogAutomation(automation, Date.now());

  return (
    <QueryClientProvider client={queryClient}>
      <AutomationDialog
        automation={dialogAutomation}
        onOpenChange={(open) => {
          if (!open) {
            onClose();
          }
        }}
        onSaved={() => {
          const saved = pendingRef.current;

          pendingRef.current = null;

          if (saved !== null) {
            onSave(saved);
          }
        }}
        open
      />
    </QueryClientProvider>
  );
}
