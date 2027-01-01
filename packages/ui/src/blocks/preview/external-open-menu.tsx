import { useQuery } from "@tanstack/react-query";
import type {
  ExternalAppOption,
  ExternalOpenTargetKind,
} from "@workspace/shared/desktop-open";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import { ButtonGroup } from "@workspace/ui/components/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { toast } from "@workspace/ui/components/toast";
import {
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
} from "@workspace/ui/icons";
import {
  isMacDesktopPlatform,
  listExternalApps,
  openPathWithApp,
  showItemInFolder,
  useCanOpenLocally,
} from "@workspace/ui/lib/desktop";
import {
  readPreferredExternalApp,
  subscribePreferredExternalApps,
  writePreferredExternalApp,
} from "@workspace/ui/lib/external-open-prefs";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

export interface ExternalOpenTargetProps {
  readonly kind: ExternalOpenTargetKind;
  readonly filename: string;
  readonly mediaType?: string;
  /** Lazily resolve the local absolute path only when an action is invoked. */
  readonly resolvePath: () => Promise<string>;
}

export interface ExternalOpenSplitButtonProps extends ExternalOpenTargetProps {
  readonly className?: string;
  readonly size?: "xs" | "sm";
  readonly variant?: "ghost" | "outline";
  readonly showLabel?: boolean;
}

export interface ExternalOpenContextMenuProps extends ExternalOpenTargetProps {
  readonly onClose: () => void;
}

function usePreferredAppId(preferenceKey: string | undefined): string | null {
  return React.useSyncExternalStore(
    subscribePreferredExternalApps,
    () =>
      preferenceKey === undefined
        ? null
        : readPreferredExternalApp(preferenceKey),
    () => null
  );
}

function useExternalOpenMenuState({
  filename,
  kind,
  mediaType,
  resolvePath,
}: ExternalOpenTargetProps) {
  const { t } = useTranslation();
  const canOpen = useCanOpenLocally();
  const [busy, setBusy] = React.useState(false);

  const discoveryQuery = useQuery({
    queryKey: ["desktop-external-open-apps", kind, filename, mediaType ?? ""],
    queryFn: async () =>
      await listExternalApps({
        kind,
        filename,
        ...(mediaType === undefined ? {} : { mediaType }),
      }),
    enabled: canOpen && filename.trim() !== "",
    staleTime: 60_000,
    retry: false,
  });

  const discovery = discoveryQuery.data;
  const isDiscovering = discoveryQuery.isPending;
  const preferenceKey = discovery?.preferenceKey;
  const rememberedAppId = usePreferredAppId(preferenceKey);

  const apps = discovery?.apps ?? [];
  const primaryApps = apps.filter((item) => item.category === "primary");
  const otherApps = apps.filter((item) => item.category === "other");
  const preferredApp =
    apps.find((item) => item.id === rememberedAppId) ?? apps[0];
  const canOpenDefault = discovery?.canOpenDefault ?? false;
  const executableRestricted = discovery?.executableRestricted ?? false;
  const revealLabel = isMacDesktopPlatform()
    ? t("externalOpen.showInFinder")
    : t("externalOpen.showInFolder");

  const runOpen = async (app?: ExternalAppOption): Promise<void> => {
    setBusy(true);
    try {
      const targetPath = await resolvePath();
      if (app !== undefined) {
        if (preferenceKey !== undefined) {
          writePreferredExternalApp(preferenceKey, app.id);
        }
        await openPathWithApp({ targetPath, appId: app.id });
        return;
      }
      await openPathWithApp({ targetPath });
    } catch (error) {
      toast.error(t("externalOpen.openFailed"), {
        description: getErrorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const runReveal = async (): Promise<void> => {
    setBusy(true);
    try {
      const targetPath = await resolvePath();
      await showItemInFolder(targetPath);
    } catch (error) {
      toast.error(t("externalOpen.revealFailed"), {
        description: getErrorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    canOpen,
    canOpenDefault,
    executableRestricted,
    isDiscovering,
    otherApps,
    preferredApp,
    primaryApps,
    revealLabel,
    runOpen,
    runReveal,
  };
}

function ExternalAppGlyph({
  app,
  className = "size-3.5",
}: {
  readonly app?: ExternalAppOption;
  readonly className?: string;
}) {
  if (app?.iconDataUrl) {
    return (
      <img
        alt=""
        aria-hidden="true"
        className={cn("shrink-0 rounded-xs object-contain", className)}
        src={app.iconDataUrl}
      />
    );
  }
  return <ExternalLinkIcon className={cn("shrink-0", className)} />;
}

/**
 * Split button showing the preferred/default OS app on the left and a dropdown
 * of type-matched installed apps plus "Show in Finder / folder" on the right.
 */
export function ExternalOpenSplitButton({
  className,
  filename,
  kind,
  mediaType,
  resolvePath,
  showLabel = true,
  size = "xs",
  variant = "ghost",
}: ExternalOpenSplitButtonProps) {
  const { t } = useTranslation();
  const {
    busy,
    canOpen,
    canOpenDefault,
    executableRestricted,
    isDiscovering,
    otherApps,
    preferredApp,
    primaryApps,
    revealLabel,
    runOpen,
    runReveal,
  } = useExternalOpenMenuState({ filename, kind, mediaType, resolvePath });

  if (!canOpen) {
    return null;
  }

  const primaryFallsBackToReveal =
    !isDiscovering && preferredApp === undefined && !canOpenDefault;
  const primaryLabel = primaryFallsBackToReveal
    ? revealLabel
    : preferredApp !== undefined
      ? preferredApp.name
      : t("externalOpen.open");
  const primaryAriaLabel = primaryFallsBackToReveal
    ? revealLabel
    : preferredApp !== undefined
      ? t("externalOpen.openWithApp", { app: preferredApp.name })
      : t("externalOpen.open");

  const handlePrimaryClick = (): void => {
    if (primaryFallsBackToReveal) {
      void runReveal();
      return;
    }
    void runOpen(preferredApp);
  };

  const triggerSize = size === "sm" ? "icon-sm" : "icon-xs";

  return (
    <ButtonGroup
      className={cn("shrink-0", className)}
      data-part="external-open-button"
    >
      <Button
        aria-label={primaryAriaLabel}
        className="max-w-36"
        disabled={busy || isDiscovering}
        onClick={handlePrimaryClick}
        size={showLabel ? size : triggerSize}
        title={primaryAriaLabel}
        type="button"
        variant={variant}
      >
        {primaryFallsBackToReveal ? (
          <FolderOpenIcon className="size-3.5 shrink-0" />
        ) : (
          <ExternalAppGlyph app={preferredApp} />
        )}
        {showLabel ? <span className="truncate">{primaryLabel}</span> : null}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("externalOpen.openMenu")}
              className="px-1"
              disabled={busy}
              size={triggerSize}
              title={t("externalOpen.openMenu")}
              type="button"
              variant={variant}
            />
          }
        >
          <ChevronDownIcon className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {primaryApps.length > 0 ? (
            primaryApps.map((app) => {
              const isSelected = preferredApp?.id === app.id;
              return (
                <DropdownMenuItem
                  key={app.id}
                  onClick={() => {
                    void runOpen(app);
                  }}
                >
                  <ExternalAppGlyph app={app} className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{app.name}</span>
                  {isSelected ? (
                    <CheckIcon className="ml-auto size-3.5 text-muted-foreground" />
                  ) : null}
                </DropdownMenuItem>
              );
            })
          ) : canOpenDefault ? (
            <DropdownMenuItem
              onClick={() => {
                void runOpen();
              }}
            >
              <ExternalLinkIcon className="size-4" />
              <span className="min-w-0 flex-1 truncate">
                {t("externalOpen.systemDefault")}
              </span>
            </DropdownMenuItem>
          ) : executableRestricted ? (
            <DropdownMenuLabel>
              {t("externalOpen.executableBlocked")}
            </DropdownMenuLabel>
          ) : null}

          {otherApps.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {t("externalOpen.otherApps")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-52">
                {otherApps.map((app) => {
                  const isSelected = preferredApp?.id === app.id;
                  return (
                    <DropdownMenuItem
                      key={app.id}
                      onClick={() => {
                        void runOpen(app);
                      }}
                    >
                      <ExternalAppGlyph app={app} className="size-4" />
                      <span className="min-w-0 flex-1 truncate">
                        {app.name}
                      </span>
                      {isSelected ? (
                        <CheckIcon className="ml-auto size-3.5 text-muted-foreground" />
                      ) : null}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              void runReveal();
            }}
          >
            <FolderOpenIcon className="size-4" />
            <span className="min-w-0 flex-1 truncate">{revealLabel}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

/** Close a `@pierre/trees` context menu cleanly when a node has no actions. */
export function CloseTreeContextMenu({
  onClose,
}: {
  readonly onClose: () => void;
}) {
  React.useEffect(() => {
    onClose();
  }, [onClose]);
  return null;
}

/**
 * Context menu body rendered inside `@pierre/trees` `renderContextMenu` so
 * right-clicking any file or folder offers type-matched OS apps and Reveal.
 */
export function ExternalOpenContextMenu({
  filename,
  kind,
  mediaType,
  onClose,
  resolvePath,
}: ExternalOpenContextMenuProps) {
  const { t } = useTranslation();
  const [showOther, setShowOther] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const {
    canOpen,
    canOpenDefault,
    executableRestricted,
    otherApps,
    preferredApp,
    primaryApps,
    revealLabel,
    runOpen,
    runReveal,
  } = useExternalOpenMenuState({ filename, kind, mediaType, resolvePath });

  if (!canOpen) {
    return <CloseTreeContextMenu onClose={onClose} />;
  }

  const handleOpen = (app?: ExternalAppOption): void => {
    onClose();
    void runOpen(app);
  };

  const handleReveal = (): void => {
    onClose();
    void runReveal();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]'
      ) ?? []),
    ];
    if (items.length === 0) {
      return;
    }
    const currentIndex = items.indexOf(
      document.activeElement as HTMLButtonElement
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  };

  const itemClass =
    "flex min-h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-sm text-popover-foreground select-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground";

  const renderAppButton = (app: ExternalAppOption) => {
    const isSelected = preferredApp?.id === app.id;
    return (
      <button
        className={itemClass}
        key={app.id}
        onClick={() => handleOpen(app)}
        role="menuitem"
        type="button"
      >
        <ExternalAppGlyph app={app} className="size-4" />
        <span className="min-w-0 flex-1 truncate">{app.name}</span>
        {isSelected ? (
          <CheckIcon className="ml-auto size-3.5 text-muted-foreground" />
        ) : null}
      </button>
    );
  };

  return (
    <div
      className="min-w-48 max-w-64 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-md"
      data-part="menu"
      onKeyDown={handleKeyDown}
      ref={menuRef}
      role="menu"
      tabIndex={-1}
    >
      {primaryApps.length > 0 ? (
        primaryApps.map(renderAppButton)
      ) : canOpenDefault ? (
        <button
          className={itemClass}
          onClick={() => handleOpen()}
          role="menuitem"
          type="button"
        >
          <ExternalLinkIcon className="size-4" />
          <span className="min-w-0 flex-1 truncate">
            {t("externalOpen.systemDefault")}
          </span>
        </button>
      ) : executableRestricted ? (
        <div className="px-2 py-1 font-medium text-muted-foreground text-xs">
          {t("externalOpen.executableBlocked")}
        </div>
      ) : null}

      {otherApps.length > 0 ? (
        <>
          <button
            aria-expanded={showOther}
            className={itemClass}
            onClick={() => setShowOther((open) => !open)}
            role="menuitem"
            type="button"
          >
            <span className="min-w-0 flex-1 truncate">
              {t("externalOpen.otherApps")}
            </span>
            <ChevronDownIcon
              className={cn(
                "size-3.5 text-muted-foreground transition-transform",
                showOther ? "rotate-180" : ""
              )}
            />
          </button>
          {showOther ? (
            <div className="pl-2">{otherApps.map(renderAppButton)}</div>
          ) : null}
        </>
      ) : null}

      <hr className="-mx-1 my-1 border-0 border-t border-border" />
      <button
        className={itemClass}
        onClick={handleReveal}
        role="menuitem"
        type="button"
      >
        <FolderOpenIcon className="size-4" />
        <span className="min-w-0 flex-1 truncate">{revealLabel}</span>
      </button>
    </div>
  );
}
