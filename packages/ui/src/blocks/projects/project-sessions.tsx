import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { HoverScrollText } from "@workspace/ui/components/hover-scroll-text";
import {
  SidebarMenuItem,
  SidebarMenuSubButton,
} from "@workspace/ui/components/sidebar";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { client } from "../../lib/transport/orpc";
import { RelativeTime } from "../relative-time";
import { SessionDeleteDialog } from "../session/session-delete-dialog";
import type { DeletableSession } from "../session/session-delete-dialog";
import { SessionList } from "../session/session-list";
import { SessionRenameDialog } from "../session/session-rename-dialog";
import type { RenamableSession } from "../session/session-rename-dialog";
import { SessionRowMenuItems } from "../session/session-row-actions";
import { SessionStatus } from "../session/session-status";
import { SidebarRowMenu } from "../sidebar/sidebar-row-menu";

const SESSION_PAGE_SIZE = 30;

/**
 * 项目下挂的会话列表。和 `NavSessions` 同一个取数方式，只是多了 `projectId`
 * 过滤；查询 key 以 `["list_sessions", ...]` 开头，别处失效会话列表时这里会
 * 跟着刷新。
 */
export function ProjectSessions({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState<RenamableSession | null>(null);
  const [deleting, setDeleting] = useState<DeletableSession | null>(null);

  const { data, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: ["list_sessions", "project", projectId],
      queryFn: ({ pageParam }) =>
        client.session.listSessions({
          cursor: pageParam,
          limit: SESSION_PAGE_SIZE,
          direction: "desc",
          projectId,
        }),
      initialPageParam: undefined as string | undefined,
      // 游标由服务端给出：排序键是 (updatedAt, id)，这里拼不出来。
      getNextPageParam: (lastPage) => lastPage.nextCursor,
    });

  const sentinelRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (sentinel === null || !hasNextPage || isFetching) {
      return;
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        fetchNextPage();
      }
    });
    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [hasNextPage, isFetching, fetchNextPage]);

  const sessions = data?.pages.flatMap((page) => page.sessions) ?? [];

  return (
    <>
      <SessionList>
        {sessions.map((session) => (
          <SidebarMenuItem key={session.id} className="group/item">
            <SidebarMenuSubButton
              className="group/scroll w-full cursor-pointer"
              onClick={() => navigate({ to: `/sessions/${session.id}` })}
              render={<button type="button" />}
            >
              <SessionStatus status={session.status} />
              <HoverScrollText
                className="flex-1"
                value={session.title || t("sessions.untitled")}
              />
              {/* 行尾的槽位：平时显时间，悬停时让给右边出现的「…」。 */}
              <RelativeTime
                at={session.updatedAt}
                className="transition-opacity duration-150 group-hover/item:opacity-0 group-focus-within/item:opacity-0"
              />
            </SidebarMenuSubButton>
            <SidebarRowMenu
              label={t("sessions.actions")}
              className="top-1/2 -translate-y-1/2"
            >
              <SessionRowMenuItems
                session={session}
                onRename={() => {
                  setRenaming({ id: session.id, title: session.title });
                }}
                onDelete={() => {
                  setDeleting({ id: session.id, title: session.title });
                }}
              />
            </SidebarRowMenu>
          </SidebarMenuItem>
        ))}
        {!isFetching && sessions.length === 0 ? (
          <li className="px-2 py-1 text-xs text-sidebar-foreground/50">
            {t("projects.noSessions")}
          </li>
        ) : null}
        {isFetchingNextPage ? (
          <li className="px-2 py-1 text-xs text-sidebar-foreground/50">
            {t("sessions.loadingMore")}
          </li>
        ) : null}
        <li ref={sentinelRef} aria-hidden="true" className="h-px" />
      </SessionList>
      <SessionRenameDialog session={renaming} onOpenChange={setRenaming} />
      <SessionDeleteDialog session={deleting} onOpenChange={setDeleting} />
    </>
  );
}
