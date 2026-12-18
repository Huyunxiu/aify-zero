import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Avatar, AvatarFallback } from "../../components/avatar";
import { Badge } from "../../components/badge";
import { Bubble, BubbleContent } from "../../components/bubble";
import { Button } from "../../components/button";
import { cn } from "../../lib/utils";
import { Icon } from "./icon";
import { ICON_NAMES, ICONS } from "./icon-set";
import type { IconName } from "./icon-set";

type SidebarRowProps = {
  readonly active?: boolean;
  readonly badge?: string;
  readonly children: ReactNode;
  readonly icon: ReactNode;
  readonly onClick?: () => void;
  readonly shortcut?: string;
};

function SidebarRow({
  active = false,
  badge,
  children,
  icon,
  onClick,
  shortcut,
}: SidebarRowProps) {
  const content = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {badge === undefined ? null : (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-warning-foreground text-xs tabular-nums">
          {badge}
        </span>
      )}
      {shortcut === undefined ? null : (
        <span className="text-sidebar-foreground/40 text-xs">{shortcut}</span>
      )}
    </>
  );
  const classes = cn(
    "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors duration-150 ease-out",
    active
      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
      : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
    onClick === undefined ? null : "cursor-pointer"
  );

  if (onClick === undefined) {
    return <div className={classes}>{content}</div>;
  }

  return (
    <button className={classes} onClick={onClick} type="button">
      {content}
    </button>
  );
}

function SidebarLabel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-8 items-center gap-1 px-2 font-normal text-sidebar-foreground/60 text-xs">
      <span className="truncate">{children}</span>
      <Icon className="opacity-60" name="chevron-down" size={12} />
    </div>
  );
}

function SessionRow({
  active = false,
  children,
  time,
}: {
  readonly active?: boolean;
  readonly children: ReactNode;
  readonly time: string;
}) {
  return (
    <div
      className={cn(
        "group flex h-8 items-center gap-2 rounded-md pr-2 pl-6 text-sm transition-colors duration-150 ease-out",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      )}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          active ? "bg-primary" : "bg-sidebar-foreground/25"
        )}
      />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <span className="text-sidebar-foreground/40 text-xs tabular-nums group-hover:hidden">
        {time}
      </span>
      <span className="hidden group-hover:flex">
        <Icon name="more-horizontal" size={14} />
      </span>
    </div>
  );
}

function Sidebar({ onNewSession }: { readonly onNewSession: () => void }) {
  return (
    <aside
      aria-label="Application sidebar"
      className="hidden w-64 shrink-0 flex-col px-2 py-2 md:flex"
    >
      <div className="flex flex-col gap-0.5">
        <SidebarRow
          icon={<Icon name="plus" trigger="auto" />}
          onClick={onNewSession}
          shortcut="⌘N"
        >
          New session
        </SidebarRow>
        <SidebarRow badge="1" icon={<Icon name="calendar-clock" />}>
          Automations
        </SidebarRow>
      </div>

      <div className="mt-4 flex flex-col gap-0.5">
        <SidebarLabel>Bots</SidebarLabel>
        <SidebarRow active icon={<Icon name="bot" />}>
          Aify
        </SidebarRow>
        <SidebarRow icon={<Icon name="bot" />}>Review Bot</SidebarRow>
      </div>

      <div className="mt-4 flex flex-col gap-0.5">
        <SidebarLabel>Projects</SidebarLabel>
        <SidebarRow icon={<Icon name="folder-open" />}>aify-zero</SidebarRow>
        <SessionRow active time="2m">
          Icon system migration
        </SessionRow>
        <SessionRow time="1h">Composer shortcuts</SessionRow>
        <SessionRow time="3h">Session ledger review</SessionRow>
        <SidebarRow icon={<Icon name="folder" />}>design-system</SidebarRow>
      </div>

      <div className="mt-auto flex flex-col gap-0.5">
        <SidebarRow icon={<Icon name="settings" />} shortcut="⌘,">
          Settings
        </SidebarRow>
        <SidebarRow icon={<Icon name="circle-help" />}>Help</SidebarRow>
      </div>
    </aside>
  );
}

function IconButton({
  active,
  className,
  label,
  name,
  onClick,
  variant = "ghost",
}: {
  readonly active?: boolean;
  readonly className?: string;
  readonly label: string;
  readonly name: IconName;
  readonly onClick: () => void;
  readonly variant?: "default" | "ghost" | "outline" | "secondary";
}) {
  return (
    <Button
      aria-label={label}
      aria-pressed={active}
      className={className}
      onClick={onClick}
      size="icon-sm"
      title={label}
      type="button"
      variant={variant}
    >
      <Icon name={name} size={16} trigger="auto" />
    </Button>
  );
}

const STEPS: readonly {
  readonly duration: string;
  readonly icon: IconName;
  readonly label: string;
  readonly meta?: string;
  readonly status: "complete" | "failed";
}[] = [
  {
    duration: "0.4s",
    icon: "file-text",
    label: "Read packages/ui/src/theme/icon-stroke.ts",
    meta: "38 lines",
    status: "complete",
  },
  {
    duration: "0.2s",
    icon: "search",
    label: "Search lucide-react",
    meta: "114 icons",
    status: "complete",
  },
  {
    duration: "1.1s",
    icon: "square-terminal",
    label: "Run vp test packages/ui",
    meta: "18 passed",
    status: "complete",
  },
  {
    duration: "0.6s",
    icon: "pencil-line",
    label: "Write icon-set.tsx",
    meta: "1 file",
    status: "complete",
  },
  {
    duration: "0.1s",
    icon: "globe",
    label: "Fetch icons.kubai.design/docs/react",
    meta: "React API",
    status: "complete",
  },
];

function StepRow({
  duration,
  icon,
  label,
  meta,
  status,
}: (typeof STEPS)[number]) {
  return (
    <div className="group/step relative flex h-7 w-full items-center justify-between gap-2 text-sm transition-colors hover:text-foreground">
      <div className="flex w-fit max-w-full min-w-0 items-center gap-2 group-hover/step:underline">
        <span className="relative flex size-4 shrink-0 items-center justify-center">
          <Icon className="group-hover/step:hidden" name={icon} size={16} />
          <Icon
            className="hidden group-hover/step:block"
            name="arrow-up-right"
            size={16}
          />
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {meta === undefined ? null : (
          <span className="shrink-0 text-muted-foreground/70 text-xs">
            {meta}
          </span>
        )}
      </div>
      <div className="flex h-full shrink-0 items-center gap-2">
        <span className="shrink-0 font-mono text-muted-foreground/70 text-xs tabular-nums">
          {duration}
        </span>
        <Icon
          className={
            status === "complete" ? "text-success" : "text-destructive"
          }
          name={status === "complete" ? "circle-check" : "circle-alert"}
          size={14}
        />
      </div>
    </div>
  );
}

function Chain({
  open,
  onToggle,
}: {
  readonly onToggle: () => void;
  readonly open: boolean;
}) {
  return (
    <div className="mt-2">
      <button
        aria-expanded={open}
        className="group/chain flex h-7 w-full cursor-pointer items-center gap-2 text-left text-muted-foreground text-sm transition-colors duration-150 ease-out hover:text-foreground"
        onClick={onToggle}
        type="button"
      >
        <Icon
          className={cn(
            "transition-transform duration-150 ease-out motion-reduce:transition-none",
            open ? "rotate-0" : "-rotate-90"
          )}
          name="chevron-down"
          size={16}
        />
        <span>Worked for 2.4s</span>
        <span className="font-mono text-muted-foreground/70 text-xs tabular-nums">
          5 steps
        </span>
      </button>

      {open ? (
        <div className="mt-1 flex flex-col gap-0.5 pl-6">
          {STEPS.map((step) => (
            <StepRow key={step.label} {...step} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ApprovalCard({
  state,
  onAllow,
  onDeny,
}: {
  readonly onAllow: () => void;
  readonly onDeny: () => void;
  readonly state: "pending" | "allowed" | "denied";
}) {
  return (
    <div className="mt-3 rounded-lg border border-border bg-card p-3">
      <div className="flex items-start gap-2">
        <Icon
          className="mt-0.5 text-warning"
          name="shield-question"
          size={16}
        />
        <div className="min-w-0 flex-1">
          <div className="text-sm">Allow this command?</div>
          <div className="mt-1 font-mono text-muted-foreground text-xs">
            vp test packages/ui
          </div>
          {state === "pending" ? (
            <div className="mt-3 flex items-center gap-2">
              <Button
                onClick={onAllow}
                size="xs"
                type="button"
                variant="outline"
              >
                <Icon name="check" size={14} trigger="auto" />
                Allow once
              </Button>
              <Button onClick={onDeny} size="xs" type="button" variant="ghost">
                <Icon name="x" size={14} trigger="auto" />
                Deny
              </Button>
            </div>
          ) : (
            <Badge
              className="mt-3"
              variant={state === "allowed" ? "secondary" : "outline"}
            >
              <Icon
                name={state === "allowed" ? "check" : "x"}
                size={12}
                trigger="auto"
              />
              {state === "allowed" ? "Allowed" : "Denied"}
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
}

function ArtifactStrip({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <button
      className="mt-3 flex w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-accent"
      onClick={onOpen}
      type="button"
    >
      <Icon className="text-muted-foreground" name="layers" size={16} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">Kubai icon mapping</span>
        <span className="block text-muted-foreground text-xs">
          114 icons · 1 file
        </span>
      </span>
      <Icon className="text-muted-foreground" name="chevron-right" size={16} />
    </button>
  );
}

function UserMessage({ text }: { readonly text: string }) {
  return (
    <div className="group flex justify-end gap-2">
      <div className="flex max-w-[80%] flex-col items-end gap-1.5">
        <Bubble align="end" variant="muted">
          <BubbleContent>{text}</BubbleContent>
        </Bubble>
        <div className="flex items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            aria-label="Copy message"
            onClick={() => {
              void navigator.clipboard?.writeText(text);
            }}
            size="icon-xs"
            title="Copy message"
            type="button"
            variant="ghost"
          >
            <Icon name="copy" size={14} trigger="auto" />
          </Button>
        </div>
      </div>
      <Avatar className="mt-0.5" size="sm">
        <AvatarFallback>U</AvatarFallback>
      </Avatar>
    </div>
  );
}

function AssistantAnswer({
  chainOpen,
  copied,
  forked,
  onCopy,
  onFork,
  onOpenCoverage,
  onToggleChain,
}: {
  readonly chainOpen: boolean;
  readonly copied: boolean;
  readonly forked: boolean;
  readonly onCopy: () => void;
  readonly onFork: () => void;
  readonly onOpenCoverage: () => void;
  readonly onToggleChain: () => void;
}) {
  return (
    <div className="group flex gap-2">
      <Avatar className="mt-0.5" size="sm">
        <AvatarFallback>
          <Icon name="bot" size={14} />
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm">Aify</span>
          <span className="text-muted-foreground text-xs">2m ago</span>
          {forked ? (
            <Badge className="h-4 px-1.5" variant="outline">
              Forked
            </Badge>
          ) : null}
        </div>
        <div className="mt-1">
          <Chain onToggle={onToggleChain} open={chainOpen} />
        </div>
        <p className="mt-3 text-sm leading-relaxed">
          The icon layer is ready. I mapped all 114 Lucide glyphs to Kubai line
          icons and kept the 1.5 stroke weight. The line family also gives us
          line two-tone, solid, and solid-tint variants from the same drawing.
          Flip the picker at the top to compare.
        </p>
        <ArtifactStrip onOpen={onOpenCoverage} />
        <div className="mt-2 flex items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            aria-label={copied ? "Copied" : "Copy answer"}
            onClick={onCopy}
            size="icon-xs"
            title={copied ? "Copied" : "Copy answer"}
            type="button"
            variant="ghost"
          >
            <Icon name={copied ? "check" : "copy"} size={14} trigger="auto" />
          </Button>
          <Button
            aria-label="Fork from here"
            onClick={onFork}
            size="icon-xs"
            title="Fork from here"
            type="button"
            variant="ghost"
          >
            <Icon name="split" size={14} trigger="auto" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function Composer({ onSend }: { readonly onSend: (text: string) => void }) {
  const [draft, setDraft] = useState(
    "Compare the line and two-tone icons at 16px."
  );
  const [attachments, setAttachments] = useState<readonly string[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const send = () => {
    const text = draft.trim();

    if (text.length === 0) {
      return;
    }

    onSend(text);
    setDraft("");
  };

  return (
    <div className="border-border border-t bg-background">
      <div className="mx-auto w-full max-w-3xl px-6 py-4">
        <div className="rounded-xl border border-border bg-card shadow-xs">
          <div className="px-3 pt-3">
            {attachments.length === 0 ? null : (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((name) => (
                  <span
                    className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs"
                    key={name}
                  >
                    <Icon name="paperclip" size={12} />
                    {name}
                    <button
                      aria-label={`Remove ${name}`}
                      className="rounded-sm text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        setAttachments((current) =>
                          current.filter((item) => item !== name)
                        );
                      }}
                      type="button"
                    >
                      <Icon name="x" size={12} trigger="auto" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <textarea
              aria-label="Message"
              className="min-h-16 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  send();
                }
              }}
              placeholder="What would you like to know?"
              ref={inputRef}
              rows={2}
              value={draft}
            />
          </div>
          <div className="flex items-center gap-1 px-2 pb-2">
            <Button
              aria-label="Add a message"
              onClick={() => {
                inputRef.current?.focus();
              }}
              size="icon-sm"
              title="Add a message"
              type="button"
              variant="ghost"
            >
              <Icon name="plus" size={16} trigger="auto" />
            </Button>
            <Button
              aria-label="Attach a file"
              onClick={() => {
                setAttachments((current) =>
                  current.includes("icon-map.json")
                    ? current
                    : [...current, "icon-map.json"]
                );
              }}
              size="icon-sm"
              title="Attach a file"
              type="button"
              variant="ghost"
            >
              <Icon name="paperclip" size={16} trigger="auto" />
            </Button>
            <Button
              aria-label="Attach an image"
              onClick={() => {
                setAttachments((current) =>
                  current.includes("preview.png")
                    ? current
                    : [...current, "preview.png"]
                );
              }}
              size="icon-sm"
              title="Attach an image"
              type="button"
              variant="ghost"
            >
              <Icon name="image" size={16} trigger="auto" />
            </Button>

            <div className="mx-1 h-4 w-px bg-border" />

            <div className="flex items-center gap-1 rounded-md px-2 py-1 text-muted-foreground text-xs">
              <Icon name="sparkles" size={14} />
              DeepSeek V4
              <Icon name="chevron-down" size={12} />
            </div>
            <div className="flex items-center gap-1 rounded-md px-2 py-1 text-muted-foreground text-xs">
              <Icon name="shield-check" size={14} />
              Edit
            </div>

            <div className="ml-auto flex items-center gap-2 text-muted-foreground text-xs">
              <span className="flex items-center gap-1 tabular-nums">
                <Icon name="gauge" size={14} />
                42%
              </span>
              <Button
                aria-label="Send message"
                disabled={draft.trim().length === 0}
                onClick={send}
                size="icon-sm"
                title="Send message"
                type="button"
                variant="default"
              >
                <Icon name="corner-down-left" size={16} trigger="auto" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function RightPanel({
  onClose,
  onDownload,
  onOpenCoverage,
  onOpenSite,
}: {
  readonly onClose: () => void;
  readonly onDownload: () => void;
  readonly onOpenCoverage: () => void;
  readonly onOpenSite: () => void;
}) {
  return (
    <aside
      aria-label="Session panel"
      className="hidden w-80 shrink-0 flex-col border-border border-l lg:flex"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-border border-b px-4">
        <Icon name="layers" size={16} />
        <span className="font-medium text-sm">Artifacts</span>
        <div className="ml-auto">
          <IconButton label="Close panel" name="x" onClick={onClose} />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-start gap-2">
            <Icon
              className="mt-0.5 text-muted-foreground"
              name="file-text"
              size={16}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">Kubai icon mapping</div>
              <div className="text-muted-foreground text-xs">
                114 icons · TypeScript
              </div>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-1">
            <IconButton
              label="Download icon mapping"
              name="download"
              onClick={onDownload}
              variant="outline"
            />
            <IconButton
              label="Open Kubai Icons"
              name="external-link"
              onClick={onOpenSite}
              variant="outline"
            />
            <IconButton
              label="View all icons"
              name="layers"
              onClick={onOpenCoverage}
              variant="outline"
            />
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-start gap-2">
            <Icon
              className="mt-0.5 text-muted-foreground"
              name="file-text"
              size={16}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">Prototype notes</div>
              <div className="text-muted-foreground text-xs">
                5 drawings · 1 screen
              </div>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2 text-muted-foreground text-xs">
            <Icon name="info" size={14} />
            <span>
              Line, line two-tone, solid, solid tint, and the current Lucide
              set.
            </span>
          </div>
        </div>

        <div className="mt-auto rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <Icon name="layers" size={14} />
            <span>114 Lucide icons mapped</span>
          </div>
          <Button
            className="mt-2 w-full"
            onClick={onOpenCoverage}
            size="sm"
            type="button"
            variant="outline"
          >
            <Icon name="layers" size={14} trigger="auto" />
            View all icons
          </Button>
        </div>
      </div>
    </aside>
  );
}

function CoverageDialog({
  onClose,
  open,
}: {
  readonly onClose: () => void;
  readonly open: boolean;
}) {
  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKey);

    return () => {
      window.removeEventListener("keydown", handleKey);
    };
  }, [onClose, open]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm">
      <button
        aria-label="Close icon coverage"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        type="button"
      />
      <dialog
        aria-labelledby="kubai-coverage-title"
        aria-modal="true"
        className="inset-auto relative m-0 flex max-h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card p-0 text-foreground shadow-xl"
        open
      >
        <div className="flex shrink-0 items-center gap-3 border-border border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-sm" id="kubai-coverage-title">
              114 icons, one set
            </h2>
            <p className="text-muted-foreground text-xs">
              Every Lucide glyph in the interface, in the selected drawing.
            </p>
          </div>
          <IconButton label="Close icon coverage" name="x" onClick={onClose} />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
            {ICON_NAMES.map((name) => {
              const source = ICONS[name];

              return (
                <div
                  className="flex flex-col items-center gap-2 rounded-lg border border-border bg-background p-3 text-center transition-colors hover:bg-accent"
                  key={name}
                >
                  <div className="flex size-10 items-center justify-center rounded-md bg-muted text-foreground">
                    <Icon name={name} size={24} />
                  </div>
                  <div className="w-full">
                    <div className="truncate font-medium text-xs">
                      {source.lucideName}
                    </div>
                    <div className="truncate text-muted-foreground text-xs">
                      {source.kubaiName}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </dialog>
    </div>,
    document.body
  );
}

type Turn = {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
};

export function AppPreview() {
  const [chainOpen, setChainOpen] = useState(true);
  const [approval, setApproval] = useState<"pending" | "allowed" | "denied">(
    "pending"
  );
  const [copied, setCopied] = useState(false);
  const [forked, setForked] = useState(false);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [turns, setTurns] = useState<readonly Turn[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const copyAnswer = useCallback(() => {
    setCopied(true);
    window.setTimeout(() => {
      setCopied(false);
    }, 1600);
  }, []);

  const openCoverage = useCallback(() => {
    setCoverageOpen(true);
  }, []);

  const closeCoverage = useCallback(() => {
    setCoverageOpen(false);
  }, []);

  const startNewSession = useCallback(() => {
    setTurns([]);
    setApproval("pending");
    setForked(false);
    setCopied(false);
    setChainOpen(true);
  }, []);

  const send = useCallback((text: string) => {
    const userId = `user-${String(Date.now())}`;
    const assistantId = `assistant-${String(Date.now())}`;

    setTurns((current) => [...current, { id: userId, role: "user", text }]);
    window.setTimeout(() => {
      setTurns((current) => [
        ...current,
        {
          id: assistantId,
          role: "assistant",
          text: "I kept the 1.5 stroke weight and the 16px row size. The line drawing is the closest match to the current interface.",
        },
      ]);
    }, 600);
  }, []);

  useEffect(() => {
    if (turns.length === 0) {
      return;
    }

    const element = scrollRef.current;

    if (element !== null) {
      element.scrollTo({ behavior: "smooth", top: element.scrollHeight });
    }
  }, [turns]);

  const downloadMapping = useCallback(() => {
    const rows = ICON_NAMES.map((name) => {
      const source = ICONS[name];

      return {
        kubai: source.kubaiName,
        lucide: source.lucideName,
      };
    });
    const blob = new Blob([JSON.stringify(rows, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.download = "kubai-icon-map.json";
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  }, []);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-sidebar text-sidebar-foreground">
      <Sidebar onNewSession={startNewSession} />

      <main className="min-w-0 flex-1 bg-sidebar p-2 max-md:p-0">
        <div className="flex h-full min-h-0 overflow-hidden rounded-lg bg-background text-foreground shadow-md max-md:rounded-none max-md:shadow-none">
          <section className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-3 border-border border-b px-4">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate font-medium text-sm">
                  Icon system migration
                </h1>
                <Badge className="gap-1" variant="secondary">
                  <Icon name="check" size={12} trigger="auto" />
                  Done
                </Badge>
                {forked ? (
                  <Badge className="gap-1" variant="outline">
                    <Icon name="split" size={12} trigger="auto" />
                    Forked
                  </Badge>
                ) : null}
              </div>

              <div className="ml-auto flex items-center gap-1">
                <IconButton
                  label="Fork session"
                  name="split"
                  onClick={() => {
                    setForked((current) => !current);
                  }}
                />
                <IconButton
                  label={copied ? "Copied" : "Copy session"}
                  name={copied ? "check" : "copy"}
                  onClick={copyAnswer}
                />
                <IconButton
                  active={panelOpen}
                  label={panelOpen ? "Hide panel" : "Show panel"}
                  name="panel-right"
                  onClick={() => {
                    setPanelOpen((current) => !current);
                  }}
                />
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto" ref={scrollRef}>
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">
                <UserMessage text="Replace every Lucide icon with Kubai. I want to see how it feels before we commit." />

                <AssistantAnswer
                  chainOpen={chainOpen}
                  copied={copied}
                  forked={forked}
                  onCopy={copyAnswer}
                  onFork={() => {
                    setForked((current) => !current);
                  }}
                  onOpenCoverage={openCoverage}
                  onToggleChain={() => {
                    setChainOpen((current) => !current);
                  }}
                />

                <ApprovalCard
                  onAllow={() => {
                    setApproval("allowed");
                  }}
                  onDeny={() => {
                    setApproval("denied");
                  }}
                  state={approval}
                />

                {turns.map((turn) =>
                  turn.role === "user" ? (
                    <UserMessage key={turn.id} text={turn.text} />
                  ) : (
                    <div className="flex gap-2" key={turn.id}>
                      <Avatar className="mt-0.5" size="sm">
                        <AvatarFallback>
                          <Icon name="bot" size={14} />
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">Aify</span>
                          <span className="text-muted-foreground text-xs">
                            just now
                          </span>
                        </div>
                        <p className="mt-1 text-sm leading-relaxed">
                          {turn.text}
                        </p>
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>

            <Composer onSend={send} />
          </section>

          {panelOpen ? (
            <RightPanel
              onClose={() => {
                setPanelOpen(false);
              }}
              onDownload={downloadMapping}
              onOpenCoverage={openCoverage}
              onOpenSite={() => {
                window.open(
                  "https://icons.kubai.design/",
                  "_blank",
                  "noopener,noreferrer"
                );
              }}
            />
          ) : null}
        </div>
      </main>

      <CoverageDialog onClose={closeCoverage} open={coverageOpen} />
    </div>
  );
}
