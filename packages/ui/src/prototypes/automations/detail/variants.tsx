import { Button } from "@workspace/ui/components/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@workspace/ui/components/resizable";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useDetailCopy } from "./copy";
import { findRun, PRIMARY_AUTOMATION_ID } from "./data";
import type { AutomationDetail, AutomationDraft } from "./data";
import { AutomationEditor } from "./editor";
import { useAutomationModel } from "./model";
import type { AutomationModel } from "./model";
import { AutomationHeader, AutomationsListView, RunsList } from "./pieces";
import { EmptySessionPane, RunSession } from "./session";
import { PrototypeShell, PrototypeSidebar } from "./shell";

const WIDE_MIN_WIDTH = 1120;

const firstRunId = (automation: AutomationDetail | undefined): string | null =>
  automation?.runs[0]?.id ?? null;

/** The split is for wide windows; below that, every variant falls back to drill. */
function useIsWide(): boolean {
  const query = `(min-width: ${WIDE_MIN_WIDTH}px)`;
  const [wide, setWide] = React.useState(
    () => window.matchMedia(query).matches
  );

  React.useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = (): void => {
      setWide(media.matches);
    };

    setWide(media.matches);
    media.addEventListener("change", onChange);

    return () => {
      media.removeEventListener("change", onChange);
    };
  }, [query]);

  return wide;
}

function VariantFrame({
  activeAutomationId,
  children,
  model,
  reservePickerSpace = true,
}: {
  readonly activeAutomationId: string | null;
  readonly children: React.ReactNode;
  readonly model: AutomationModel;
  readonly reservePickerSpace?: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="min-h-0 flex-1">
        <PrototypeShell
          sidebar={
            <PrototypeSidebar
              activeAutomationId={activeAutomationId}
              automations={model.automations}
              now={model.now}
            />
          }
        >
          {children}
        </PrototypeShell>
      </div>
      {/* Room for the floating picker, so it never covers the card. */}
      {reservePickerSpace ? (
        <div aria-hidden className="h-16 shrink-0" />
      ) : null}
    </div>
  );
}

function TabButton({
  active,
  children,
  onClick,
}: {
  readonly active: boolean;
  readonly children: React.ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <button
      aria-selected={active}
      className={cn(
        "-mb-px flex items-center gap-1.5 border-b-2 px-0.5 py-2.5 font-medium text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
        active
          ? "border-foreground text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
      )}
      onClick={onClick}
      role="tab"
      type="button"
    >
      {children}
    </button>
  );
}

type DrillView =
  | { kind: "detail" }
  | { kind: "edit" }
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "session"; runId: string };

/**
 * Drill: one pane at a time. The list, the runs, the session, and the editor
 * each replace the last view; Back returns with the list where it was.
 */
export function DrillVariant() {
  const model = useAutomationModel();
  const [selectedId, setSelectedId] = React.useState(PRIMARY_AUTOMATION_ID);
  const [view, setView] = React.useState<DrillView>({ kind: "detail" });
  const automation =
    model.automations.find((item) => item.id === selectedId) ??
    model.automations[0];

  if (automation === undefined) {
    return null;
  }

  const openAutomation = (automationId: string): void => {
    setSelectedId(automationId);
    setView({ kind: "detail" });
  };

  const showDetail = (): React.ReactNode => (
    <>
      <AutomationHeader
        automation={automation}
        now={model.now}
        onBack={() => {
          setView({ kind: "list" });
        }}
        onEdit={() => {
          setView({ kind: "edit" });
        }}
        onRunNow={() => {
          const runId = model.runNow(automation.id);

          if (runId.length > 0) {
            setView({ kind: "session", runId });
          }
        }}
        onToggle={(enabled) => {
          model.toggleAutomation(automation.id, enabled);
        }}
      />
      <RunsList
        now={model.now}
        onSelect={(runId) => {
          setView({ kind: "session", runId });
        }}
        runs={automation.runs}
      />
    </>
  );

  const sessionRun =
    view.kind === "session" ? findRun(automation, view.runId) : undefined;

  const showSession = (): React.ReactNode => {
    if (sessionRun === undefined) {
      return showDetail();
    }

    return (
      <RunSession
        automation={automation}
        now={model.now}
        onBack={() => {
          setView({ kind: "detail" });
        }}
        onRespond={(approved, reason) => {
          model.respondToApproval(
            automation.id,
            sessionRun.id,
            approved,
            reason
          );
        }}
        onSend={(text) => {
          model.sendMessage(automation.id, sessionRun.id, text);
        }}
        run={sessionRun}
      />
    );
  };

  const content = ((): React.ReactNode => {
    switch (view.kind) {
      case "list": {
        return (
          <AutomationsListView
            automations={model.automations}
            now={model.now}
            onNew={() => {
              setView({ kind: "new" });
            }}
            onOpen={openAutomation}
          />
        );
      }
      case "new": {
        return (
          <AutomationEditor
            automation={null}
            now={model.now}
            onCancel={() => {
              setView({ kind: "list" });
            }}
            onSave={(draft) => {
              const id = model.saveAutomation(draft);

              setSelectedId(id);
              setView({ kind: "detail" });
            }}
          />
        );
      }
      case "edit": {
        return (
          <AutomationEditor
            automation={automation}
            now={model.now}
            onCancel={() => {
              setView({ kind: "detail" });
            }}
            onSave={(draft) => {
              model.saveAutomation(draft, automation.id);
              setView({ kind: "detail" });
            }}
          />
        );
      }
      case "session": {
        return showSession();
      }
      case "detail": {
        return showDetail();
      }
      default: {
        return null;
      }
    }
  })();

  return (
    <VariantFrame
      activeAutomationId={
        view.kind === "list" || view.kind === "new" ? null : automation.id
      }
      model={model}
    >
      {content}
    </VariantFrame>
  );
}

type ParallelPane = "editor" | "session";

/**
 * Split: on a wide window the run list stays on the left and the run session
 * or the editor sits on the right in a resizable second pane.
 */
export function SplitVariant() {
  const model = useAutomationModel();
  const copy = useDetailCopy();
  const isWide = useIsWide();
  const [selectedId, setSelectedId] = React.useState(PRIMARY_AUTOMATION_ID);
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(() =>
    firstRunId(
      model.automations.find((item) => item.id === PRIMARY_AUTOMATION_ID)
    )
  );
  const [pane, setPane] = React.useState<ParallelPane>("session");
  const [onList, setOnList] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [narrowOpen, setNarrowOpen] = React.useState(false);
  const automation =
    model.automations.find((item) => item.id === selectedId) ??
    model.automations[0];
  const selectedRun =
    automation === undefined ? undefined : findRun(automation, selectedRunId);

  if (automation === undefined) {
    return null;
  }

  const openAutomation = (automationId: string): void => {
    const target = model.automations.find((item) => item.id === automationId);

    setSelectedId(automationId);
    setSelectedRunId(firstRunId(target));
    setPane("session");
    setNarrowOpen(false);
    setOnList(false);
  };

  const runNow = (): void => {
    const runId = model.runNow(automation.id);

    if (runId.length === 0) {
      return;
    }

    setSelectedRunId(runId);
    setPane("session");
    setNarrowOpen(true);
  };

  const saveEdit = (draft: AutomationDraft): void => {
    model.saveAutomation(draft, automation.id);
    setPane("session");
  };

  const session = (withBack: boolean): React.ReactNode =>
    selectedRun === undefined ? (
      <EmptySessionPane
        hint={
          automation.runs.length === 0
            ? copy.noRunsHint
            : copy.noRunSelectedHint
        }
        title={copy.noRunSelected}
      />
    ) : (
      <RunSession
        automation={automation}
        now={model.now}
        onBack={
          withBack
            ? () => {
                setNarrowOpen(false);
              }
            : undefined
        }
        onRespond={(approved, reason) => {
          model.respondToApproval(
            automation.id,
            selectedRun.id,
            approved,
            reason
          );
        }}
        onSend={(text) => {
          model.sendMessage(automation.id, selectedRun.id, text);
        }}
        run={selectedRun}
      />
    );

  const editor = (onCancel: () => void): React.ReactNode => (
    <AutomationEditor
      automation={automation}
      now={model.now}
      onCancel={onCancel}
      onSave={saveEdit}
    />
  );

  let content: React.ReactNode;

  if (creating) {
    content = (
      <AutomationEditor
        automation={null}
        now={model.now}
        onCancel={() => {
          setCreating(false);
        }}
        onSave={(draft) => {
          const id = model.saveAutomation(draft);

          setSelectedId(id);
          setSelectedRunId(null);
          setPane("session");
          setNarrowOpen(false);
          setCreating(false);
          setOnList(false);
        }}
      />
    );
  } else if (onList) {
    content = (
      <AutomationsListView
        automations={model.automations}
        now={model.now}
        onNew={() => {
          setCreating(true);
        }}
        onOpen={openAutomation}
      />
    );
  } else {
    const body = isWide ? (
      <ResizablePanelGroup className="min-h-0 flex-1" orientation="horizontal">
        <ResizablePanel
          className="flex min-h-0 flex-col"
          defaultSize={360}
          maxSize={480}
          minSize={280}
        >
          <RunsList
            now={model.now}
            onSelect={(runId) => {
              setSelectedRunId(runId);
              setPane("session");
            }}
            runs={automation.runs}
            selectedRunId={selectedRunId}
          />
        </ResizablePanel>
        <ResizableHandle variant="gutter" />
        <ResizablePanel className="flex min-h-0 flex-col" minSize={360}>
          {pane === "editor"
            ? editor(() => {
                setPane("session");
              })
            : session(false)}
        </ResizablePanel>
      </ResizablePanelGroup>
    ) : pane === "editor" ? (
      editor(() => {
        setPane("session");
      })
    ) : narrowOpen ? (
      session(true)
    ) : (
      <RunsList
        now={model.now}
        onSelect={(runId) => {
          setSelectedRunId(runId);
          setNarrowOpen(true);
        }}
        runs={automation.runs}
        selectedRunId={selectedRunId}
      />
    );

    content = (
      <>
        <AutomationHeader
          automation={automation}
          now={model.now}
          onBack={() => {
            setOnList(true);
          }}
          onEdit={() => {
            setPane("editor");
          }}
          onRunNow={runNow}
          onToggle={(enabled) => {
            model.toggleAutomation(automation.id, enabled);
          }}
        />
        {body}
      </>
    );
  }

  return (
    <VariantFrame
      activeAutomationId={onList || creating ? null : automation.id}
      model={model}
    >
      {content}
    </VariantFrame>
  );
}

type DetailTab = "runs" | "settings";

/**
 * Option 2: the Automation is a subpage under Automations with two peer tabs.
 * Runs owns the history and the session beside it; Settings owns the editor.
 * A window below the wide width falls back to the drill inside the Runs tab.
 */
const EDITOR_FORM_ID = "option-two-automation-form";

export function OptionTwoPrototype({
  reservePickerSpace = true,
}: {
  /** The picker harness needs bottom room; the standalone story fills the screen. */
  readonly reservePickerSpace?: boolean;
} = {}) {
  const { t } = useTranslation();
  const model = useAutomationModel();
  const copy = useDetailCopy();
  const isWide = useIsWide();
  const [selectedId, setSelectedId] = React.useState(PRIMARY_AUTOMATION_ID);
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(() =>
    firstRunId(
      model.automations.find((item) => item.id === PRIMARY_AUTOMATION_ID)
    )
  );
  const [tab, setTab] = React.useState<DetailTab>("runs");
  const [onList, setOnList] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [narrowOpen, setNarrowOpen] = React.useState(false);
  const automation =
    model.automations.find((item) => item.id === selectedId) ??
    model.automations[0];
  const selectedRun =
    automation === undefined ? undefined : findRun(automation, selectedRunId);

  if (automation === undefined) {
    return null;
  }

  const openAutomation = (automationId: string): void => {
    const target = model.automations.find((item) => item.id === automationId);

    setSelectedId(automationId);
    setSelectedRunId(firstRunId(target));
    setTab("runs");
    setNarrowOpen(false);
    setOnList(false);
  };

  const runNow = (): void => {
    const runId = model.runNow(automation.id);

    if (runId.length === 0) {
      return;
    }

    setSelectedRunId(runId);
    setTab("runs");
    setNarrowOpen(true);
  };

  const session = (withBack: boolean): React.ReactNode =>
    selectedRun === undefined ? (
      <EmptySessionPane
        hint={
          automation.runs.length === 0
            ? copy.noRunsHint
            : copy.noRunSelectedHint
        }
        title={copy.noRunSelected}
      />
    ) : (
      <RunSession
        automation={automation}
        now={model.now}
        onBack={
          withBack
            ? () => {
                setNarrowOpen(false);
              }
            : undefined
        }
        onRespond={(approved, reason) => {
          model.respondToApproval(
            automation.id,
            selectedRun.id,
            approved,
            reason
          );
        }}
        onSend={(text) => {
          model.sendMessage(automation.id, selectedRun.id, text);
        }}
        run={selectedRun}
      />
    );

  const runsTab = (): React.ReactNode => {
    if (!isWide) {
      return narrowOpen ? (
        session(true)
      ) : (
        <RunsList
          now={model.now}
          onSelect={(runId) => {
            setSelectedRunId(runId);
            setNarrowOpen(true);
          }}
          runs={automation.runs}
          selectedRunId={selectedRunId}
          showHeading={false}
        />
      );
    }

    return (
      <ResizablePanelGroup className="min-h-0 flex-1" orientation="horizontal">
        <ResizablePanel
          className="flex min-h-0 flex-col pt-2"
          defaultSize={360}
          maxSize={460}
          minSize={280}
        >
          <RunsList
            now={model.now}
            onSelect={(runId) => {
              setSelectedRunId(runId);
            }}
            runs={automation.runs}
            selectedRunId={selectedRunId}
            showHeading={false}
          />
        </ResizablePanel>
        <ResizableHandle variant="gutter" />
        <ResizablePanel className="flex min-h-0 flex-col" minSize={360}>
          {session(false)}
        </ResizablePanel>
      </ResizablePanelGroup>
    );
  };

  let content: React.ReactNode;

  if (creating) {
    content = (
      <AutomationEditor
        automation={null}
        now={model.now}
        onCancel={() => {
          setCreating(false);
        }}
        onSave={(draft) => {
          const id = model.saveAutomation(draft);

          setSelectedId(id);
          setSelectedRunId(null);
          setTab("runs");
          setNarrowOpen(false);
          setCreating(false);
          setOnList(false);
        }}
      />
    );
  } else if (onList) {
    content = (
      <AutomationsListView
        automations={model.automations}
        now={model.now}
        onNew={() => {
          setCreating(true);
        }}
        onOpen={openAutomation}
      />
    );
  } else {
    content = (
      <>
        <AutomationHeader
          automation={automation}
          now={model.now}
          onBack={() => {
            setOnList(true);
          }}
          onRunNow={runNow}
          onToggle={(enabled) => {
            model.toggleAutomation(automation.id, enabled);
          }}
        />
        <div className="flex shrink-0 items-center justify-between gap-5 border-b border-border px-5">
          <div
            aria-label={automation.name}
            className="flex items-center gap-5"
            role="tablist"
          >
            <TabButton
              active={tab === "runs"}
              onClick={() => {
                setTab("runs");
              }}
            >
              {copy.runs}
              <span className="font-normal text-muted-foreground text-xs tabular-nums">
                {automation.runs.length}
              </span>
            </TabButton>
            <TabButton
              active={tab === "settings"}
              onClick={() => {
                setTab("settings");
              }}
            >
              {copy.settings}
            </TabButton>
          </div>
          {tab === "settings" ? (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                onClick={() => {
                  setTab("runs");
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("automations.cancel")}
              </Button>
              <Button form={EDITOR_FORM_ID} size="sm" type="submit">
                {t("automations.save")}
              </Button>
            </div>
          ) : null}
        </div>
        <div
          aria-label={tab === "runs" ? copy.runs : copy.settings}
          className="flex min-h-0 flex-1 flex-col"
          role="tabpanel"
        >
          {tab === "settings" ? (
            <AutomationEditor
              automation={automation}
              formId={EDITOR_FORM_ID}
              header={false}
              now={model.now}
              onCancel={() => {
                setTab("runs");
              }}
              onSave={(draft) => {
                model.saveAutomation(draft, automation.id);
                setTab("runs");
              }}
            />
          ) : (
            runsTab()
          )}
        </div>
      </>
    );
  }

  return (
    <VariantFrame
      activeAutomationId={onList || creating ? null : automation.id}
      model={model}
      reservePickerSpace={reservePickerSpace}
    >
      {content}
    </VariantFrame>
  );
}
