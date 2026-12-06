import { SidebarMenuItem } from "@workspace/ui/components/sidebar";
import { SquarePenIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { NEW_SESSION_SHORTCUT } from "../lib/shortcut";

type NewSessionRowProps = {
  isActive: boolean;
  onCreate: () => void;
  shortcutAvailable: boolean;
};

/**
 * The first row of the sidebar: one full-width action with its keycap.
 *
 * The row uses the geometry of `SidebarMenuButton` — 32px high, 8px padding,
 * 16px icon, 13px text — so the rows below it form one column. It does not use
 * that primitive because its hover paint must sit inside a hover media query.
 *
 * The row starts a session; it does not mark a location. Its selected state is
 * a data attribute only, and the row rests without a fill.
 */
export function NewSessionRow({
  isActive,
  onCreate,
  shortcutAvailable,
}: NewSessionRowProps) {
  const { t } = useTranslation();

  return (
    <SidebarMenuItem>
      <button
        aria-keyshortcuts={
          shortcutAvailable ? NEW_SESSION_SHORTCUT.ariaLabel : undefined
        }
        aria-label={t("sessions.create")}
        className="group/new-session flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sidebar-foreground text-sm outline-hidden transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] [@media(any-hover:hover)_and_(any-pointer:fine)]:[&:hover]:bg-sidebar-accent/60 [@media(any-hover:hover)_and_(any-pointer:fine)]:[&:hover]:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring active:[transform:scale(0.97)] motion-reduce:transition-[background-color,color] motion-reduce:active:transform-none group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! [&_svg]:size-4 [&_svg]:shrink-0"
        data-active={isActive ? "" : undefined}
        onClick={onCreate}
        type="button"
      >
        <SquarePenIcon />
        <span className="min-w-0 flex-1 truncate">{t("sessions.create")}</span>
        {shortcutAvailable ? (
          <kbd
            aria-hidden="true"
            className="pointer-events-none inline-flex h-5 min-w-5 shrink-0 select-none items-center justify-center rounded-sm border border-sidebar-border bg-sidebar px-1 font-mono text-sidebar-foreground/60 text-xs leading-none opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] [@media(any-hover:hover)_and_(any-pointer:fine)]:[button:hover>&]:opacity-100 group-focus-visible/new-session:opacity-100 group-data-[collapsible=icon]:hidden [@media(hover:none)]:hidden"
          >
            {NEW_SESSION_SHORTCUT.label}
          </kbd>
        ) : null}
      </button>
    </SidebarMenuItem>
  );
}
