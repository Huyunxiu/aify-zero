/**
 * The Side Session View of the session panel.
 *
 * It holds one Side Session of the host session: its switcher, its actions, and
 * the conversation body. The switcher lists every persisted Side Session of the
 * host, so a reader moves between side topics without leaving the panel, and the
 * Promote action turns the current one into a top-level session in place.
 *
 * A tab with no side session shows the chooser instead: the same list, plus the
 * action that starts a new one. Closing the tab only hides it; the Delete action
 * is what removes the work.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  BotSummary,
  SessionStatus as SessionStatusValue,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import {
  ArrowUpRightIcon,
  ChevronsUpDownIcon,
  PlusIcon,
  TrashIcon,
} from "@workspace/ui/icons";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { toast } from "../../components/toast";
import { client, queryClient } from "../../lib/transport/orpc";
import { sessionTranscriptQueryKey } from "../../lib/transport/session-orpc-transport";
import { BackgroundActivityProvider } from "../background-activity/context";
import { useSessionActivityValue } from "../background-activity/use-session-activity";
import { SessionStatus } from "../session/session-status";
import { useSubagentOpener } from "../session/subagent-open";
import { TitleBar } from "../title-bar";
import { Conversation } from "../transcript/conversation";
import { useConversationClient } from "../transcript/conversation-stream";
import type { FileOpenTarget } from "../transcript/markdown-link";

/** What a Side Session list row needs: the row itself states the rest. */
type SideSessionRow = {
  id: string;
  title: string;
  status: SessionStatusValue;
};

export type SideSessionViewProps = {
  /** The session that owns every Side Session in this view. */
  readonly hostSessionId: string;
  /** The side session this tab shows; `null` on the chooser page. */
  readonly sideSessionId: string | null;
  /** Whether an opaque layer stands over the host session. */
  readonly hostCovered: boolean;
  /** Whether this tab is the active one and the panel is open. */
  readonly active: boolean;
  readonly hostModel: ModelRef | undefined;
  readonly hostModelEffort: ModelEffort | undefined;
  readonly contextWindow: number;
  readonly acceptsImage: boolean;
  readonly bot?: BotSummary | null;
  readonly botId: string;
  /** Opens a file the record links to, in this panel. */
  readonly onOpenFile: (target: FileOpenTarget) => void;
  /** Opens the background activity view of this panel. */
  readonly onOpenActivity: () => void;
  /** Opens or selects a Side Session tab in this panel, and names it in the address. */
  readonly onOpenSide: (sideSessionId: string) => void;
  /** What the tab is called now; absent until a list or a creation names it. */
  readonly tabTitle?: string;
  /** Reports a title the host's list learned, so the tab can show it too. */
  readonly onTitle: (title: string) => void;
  /** This tab leaves the panel: the side session was promoted or deleted. */
  readonly onCloseTab: () => void;
};

const sideSessionsQueryKey = (hostSessionId: string) =>
  ["listSideSessions", hostSessionId] as const;

/** What the switcher calls one Side Session, and the chooser when there is none. */
function sideLabel(side: SideSessionRow | undefined, t: TFunction): string {
  if (side === undefined) {
    return t("sideSession.chooser.title");
  }

  return side.title.trim() ? side.title : t("sideSession.untitled");
}

export function SideSessionView({
  acceptsImage,
  active,
  bot,
  botId,
  contextWindow,
  hostCovered,
  hostModel,
  hostModelEffort,
  hostSessionId,
  onCloseTab,
  onOpenActivity,
  onOpenFile,
  onOpenSide,
  onTitle,
  sideSessionId,
  tabTitle,
}: SideSessionViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);

  const listQuery = useQuery({
    queryKey: sideSessionsQueryKey(hostSessionId),
    queryFn: async () =>
      await client.session.listSideSessions({ sessionId: hostSessionId }),
    // The switcher states what each Side Session is doing now. A run that
    // starts or waits for review is not a title event, so the list asks again
    // while something is live, and stops as soon as every row is at rest.
    refetchInterval: (query) =>
      active &&
      (query.state.data?.sessions ?? []).some(
        (side) => side.status === "running" || side.status === "wait_review"
      )
        ? 5000
        : false,
  });

  const sides: SideSessionRow[] = listQuery.data?.sessions ?? [];
  const current = sides.find((side) => side.id === sideSessionId);

  // The Title Extension names a Side Session after its first turn. The tab
  // follows the name the host's list learned, so tabs and the switcher agree.
  const currentTitle = current?.title.trim();
  React.useEffect(() => {
    if (
      currentTitle === undefined ||
      currentTitle === "" ||
      currentTitle === tabTitle
    ) {
      return;
    }

    onTitle(currentTitle);
  }, [currentTitle, onTitle, tabTitle]);

  const refreshList = React.useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: sideSessionsQueryKey(hostSessionId),
    });
  }, [hostSessionId]);

  // The side record gets its own client. The chooser page has none, so its
  // client stays idle until the reader picks a Side Session.
  const conversationClient = useConversationClient({
    enabled: sideSessionId !== null,
    hydrate: sideSessionId !== null,
    onSettled: () => {
      void refreshList();
    },
    sessionId: sideSessionId ?? undefined,
    sessionKey: sideSessionId ?? `side-chooser-${hostSessionId}`,
  });
  const subagentOpener = useSubagentOpener();
  const activity = useSessionActivityValue({
    botId,
    client: conversationClient,
    openPanel: onOpenActivity,
    selectSubagent: subagentOpener.select,
    sessionId: sideSessionId ?? undefined,
  });

  const create = useMutation({
    mutationFn: async () =>
      await client.session.createSideSession({ sessionId: hostSessionId }),
    onSuccess: async ({ sessionId }) => {
      await refreshList();
      onOpenSide(sessionId);
    },
    onError: (error: unknown) => {
      toast.error(t("sideSession.failed"), {
        description: getErrorMessage(error),
      });
    },
  });

  const promote = useMutation({
    mutationFn: async (sessionId: string) =>
      await client.session.promoteSideSession({ sessionId }),
    onSuccess: async ({ session, sessionId }) => {
      // The page for this id decides whether it is a Side Session from this
      // row. Seed the promoted row before the address moves, or the old
      // `kind: "side"` answer bounces the reader back to the host.
      if (session !== null) {
        queryClient.setQueryData(["getSession", sessionId], { session });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["list_sessions"] }),
        refreshList(),
      ]);
      onCloseTab();
      await navigate({
        params: { sessionId },
        search: {},
        to: "/sessions/$sessionId",
      });
    },
    onError: (error: unknown) => {
      toast.error(t("sideSession.promoteFailed"), {
        description: getErrorMessage(error),
      });
    },
  });

  const remove = useMutation({
    mutationFn: async (sessionId: string) =>
      await client.session.deleteSession({ sessionId }),
    onSuccess: async (_result, sessionId) => {
      await refreshList();
      queryClient.removeQueries({ queryKey: ["getSession", sessionId] });
      queryClient.removeQueries({
        queryKey: sessionTranscriptQueryKey(sessionId),
      });

      // The view cannot stay on a row that is gone: the next side session takes
      // its place, and an empty list returns to the chooser.
      const next = sides.find((side) => side.id !== sessionId);
      setConfirmingDelete(false);
      // The deleted session's tab must go before another is selected, or it
      // stays mounted on a row that no longer exists.
      onCloseTab();
      if (next) {
        onOpenSide(next.id);
      }
    },
    onError: (error: unknown) => {
      setConfirmingDelete(false);
      toast.error(t("sideSession.deleteFailed"), {
        description: getErrorMessage(error),
      });
    },
  });

  const switcher = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("sideSession.switcher")}
            className="[-webkit-app-region:no-drag] min-w-0 max-w-64 justify-start gap-1.5"
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <ChevronsUpDownIcon className="size-3.5 shrink-0" />
        <span className="truncate">{sideLabel(current, t)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        {sides.length === 0 ? (
          <div className="px-2 py-1.5 text-muted-foreground text-xs">
            {t("sideSession.chooser.empty")}
          </div>
        ) : (
          sides.map((side) => (
            <DropdownMenuItem key={side.id} onClick={() => onOpenSide(side.id)}>
              <SessionStatus status={side.status} />
              <span className="min-w-0 flex-1 truncate">
                {sideLabel(side, t)}
              </span>
            </DropdownMenuItem>
          ))
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          <PlusIcon className="size-3.5" />
          {t("sideSession.new")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const actions = current ? (
    <div className="ml-auto flex items-center gap-1">
      <Button
        disabled={promote.isPending}
        onClick={() => promote.mutate(current.id)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <ArrowUpRightIcon className="size-3.5" />
        {t("sideSession.promote")}
      </Button>
      <Button
        aria-label={t("sideSession.delete")}
        className="[-webkit-app-region:no-drag]"
        onClick={() => setConfirmingDelete(true)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <TrashIcon className="size-3.5" />
      </Button>
    </div>
  ) : (
    <div className="ml-auto flex items-center gap-1">
      <Button
        disabled={create.isPending}
        onClick={() => create.mutate()}
        size="sm"
        type="button"
        variant="ghost"
      >
        <PlusIcon className="size-3.5" />
        {t("sideSession.new")}
      </Button>
    </div>
  );

  const header = (
    <>
      {switcher}
      {actions}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {sideSessionId === null ? (
        <div className="flex h-full min-h-0 flex-col">
          <TitleBar className="sticky top-0 flex h-12 shrink-0 items-center gap-2 px-4">
            {header}
          </TitleBar>
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-2 text-center">
              <p className="text-sm">{t("sideSession.chooser.description")}</p>
              <p className="text-muted-foreground text-xs">
                {t("sideSession.chooser.hint")}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <BackgroundActivityProvider value={activity}>
          <Conversation
            acceptsImage={acceptsImage}
            bot={bot}
            botId={botId}
            btwBlocked="nested"
            client={conversationClient}
            commands={[]}
            contextWindow={contextWindow}
            covered={hostCovered || !active}
            empty={{
              description: t("sideSession.empty.description"),
              title: t("sideSession.empty.title"),
            }}
            header={header}
            key={sideSessionId}
            mode="side"
            model={hostModel}
            modelEffort={hostModelEffort}
            onOpenFile={onOpenFile}
            onSettled={() => {
              void refreshList();
            }}
            readMarkRefresh={refreshList}
            sessionId={sideSessionId}
          />
        </BackgroundActivityProvider>
      )}
      <AlertDialog onOpenChange={setConfirmingDelete} open={confirmingDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sideSession.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sideSession.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("sessions.deleteCancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending || current === undefined}
              onClick={() => {
                if (current) {
                  remove.mutate(current.id);
                }
              }}
            >
              {t("sessions.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
