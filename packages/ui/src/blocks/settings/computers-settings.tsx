import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ISOLATION_TIERS, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import type {
  ComputerStatus,
  ComputerSummary,
  IsolationTier,
} from "@workspace/agent-client";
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
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { CopyButton } from "@workspace/ui/components/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { toast } from "@workspace/ui/components/toast";
import {
  AlertTriangleIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  KeyRound,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemTitle,
  SettingSeparator,
} from "./setting-frame";

type PairingTab = "sh" | "ps1" | "cli";

interface PairingResult {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: number;
  readonly brainOrigin: string;
  readonly installShCommand: string;
  readonly installPs1Command: string;
  readonly cliCommand: string;
}

function isIsolationTier(value: string): value is IsolationTier {
  return ISOLATION_TIERS.some((tier) => tier === value);
}

function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

function formatLastSeen(timestamp: number | null, neverLabel: string): string {
  if (timestamp === null) {
    return neverLabel;
  }
  return new Date(timestamp).toLocaleString();
}

function StatusBadge({ status }: { readonly status: ComputerStatus }) {
  const { t } = useTranslation();

  if (status === "online") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
        <CircleCheckIcon className="size-3.5" aria-hidden="true" />
        {t("settings.computers.status.online")}
      </span>
    );
  }
  if (status === "version_mismatch") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-warning">
        <AlertTriangleIcon className="size-3.5" aria-hidden="true" />
        {t("settings.computers.status.version_mismatch")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <CircleSlashIcon className="size-3.5" aria-hidden="true" />
      {t("settings.computers.status.offline")}
    </span>
  );
}

function ComputerMetadataLine({
  computer,
}: {
  readonly computer: ComputerSummary;
}) {
  const { t } = useTranslation();
  const platformText = computer.os
    ? computer.arch
      ? `${computer.os}/${computer.arch}`
      : computer.os
    : t("settings.computers.unknownOs");
  const shellsText =
    computer.shells.length > 0
      ? computer.shells.join(", ")
      : t("settings.computers.noShells");
  const tiersText = computer.supportedIsolationTiers.join(", ");
  const versionText = t("settings.computers.versionPair", {
    worker:
      computer.protocolVersion === null
        ? "?"
        : String(computer.protocolVersion),
    server: String(computer.serverProtocolVersion),
  });

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted-foreground tabular-nums">
      <span>{platformText}</span>
      {computer.status === "version_mismatch" ? (
        <span className="font-medium text-warning">{versionText}</span>
      ) : null}
      <span>
        {t("settings.computers.shellsLabel")}: {shellsText}
      </span>
      <span>
        {t("settings.computers.tiersLabel")}: {tiersText}
      </span>
      <span>
        {t("settings.computers.lastSeenLabel")}:{" "}
        {formatLastSeen(computer.lastSeenAt, t("settings.computers.never"))}
      </span>
    </div>
  );
}

function PairComputerDialog({
  open,
  onOpenChange,
  onPairedCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPairedCreated: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [tab, setTab] = useState<PairingTab>("sh");
  const [pairing, setPairing] = useState<PairingResult | null>(null);

  const mintMutation = useMutation({
    mutationFn: async () =>
      await client.computer.createPairingCode(
        name.trim().length > 0 ? { name: name.trim() } : {}
      ),
    onSuccess: (data) => {
      setPairing(data);
      onPairedCreated();
    },
    onError: (error) => {
      toast.error(readErrorMessage(error, t("requestFailed")));
    },
  });

  useEffect(() => {
    if (!open) {
      setName("");
      setPairing(null);
      setTab("sh");
    }
  }, [open]);

  const activeCommand =
    pairing === null
      ? ""
      : tab === "sh"
        ? pairing.installShCommand
        : tab === "ps1"
          ? pairing.installPs1Command
          : pairing.cliCommand;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="large">
        <DialogHeader>
          <DialogTitle>{t("settings.computers.pairDialog.title")}</DialogTitle>
          <DialogDescription>
            {t("settings.computers.pairDialog.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2">
            <Input
              aria-label={t("settings.computers.pairDialog.nameLabel")}
              value={name}
              placeholder={t("settings.computers.pairDialog.namePlaceholder")}
              className="flex-1 shadow-2xs"
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
            <Button
              type="button"
              loading={mintMutation.isPending}
              disabled={mintMutation.isPending}
              onClick={() => {
                mintMutation.mutate();
              }}
            >
              {pairing === null
                ? t("settings.computers.pairDialog.generate")
                : t("settings.computers.pairDialog.regenerate")}
            </Button>
          </div>

          {pairing === null ? null : (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("settings.computers.pairDialog.codeLabel")}
                  </span>
                  <code className="rounded-md bg-card px-2 py-0.5 font-mono text-xs border border-border">
                    {pairing.code}
                  </code>
                  <CopyButton
                    message={pairing.code}
                    label={t("settings.computers.pairDialog.copyCode")}
                    size="icon-sm"
                  />
                </div>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {t("settings.computers.pairDialog.expiresAt", {
                    time: new Date(pairing.expiresAt).toLocaleTimeString(),
                  })}
                </span>
              </div>

              <SegmentedControl
                size="sm"
                value={tab}
                onValueChange={(value) => {
                  if (value === "sh" || value === "ps1" || value === "cli") {
                    setTab(value);
                  }
                }}
              >
                <SegmentedControlItem value="sh">
                  {t("settings.computers.pairDialog.tabSh")}
                </SegmentedControlItem>
                <SegmentedControlItem value="ps1">
                  {t("settings.computers.pairDialog.tabPs1")}
                </SegmentedControlItem>
                <SegmentedControlItem value="cli">
                  {t("settings.computers.pairDialog.tabCli")}
                </SegmentedControlItem>
              </SegmentedControl>

              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  aria-label={t("settings.computers.pairDialog.commandLabel")}
                  value={activeCommand}
                  className="flex-1 bg-card font-mono text-xs shadow-2xs"
                />
                <CopyButton
                  message={activeCommand}
                  label={t("settings.computers.pairDialog.copyCommand")}
                  size="icon-sm"
                />
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t("settings.computers.pairDialog.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings section listing all registered Computers, their live Worker status,
 * pairing wizard, per-Computer Isolation Tier and environment variables, and
 * token revocation / deletion controls.
 */
export function ComputersSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [selectedId, setSelectedId] = useState<string>(LOCAL_COMPUTER_ID);
  const [pairOpen, setPairOpen] = useState(false);
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvValue, setNewEnvValue] = useState("");

  const listQuery = useQuery({
    queryKey: ["list_computers"],
    queryFn: async () => await client.computer.list(),
    refetchInterval: 5000,
  });

  const computers = useMemo(
    () => listQuery.data?.computers ?? [],
    [listQuery.data?.computers]
  );

  useEffect(() => {
    if (
      computers.length > 0 &&
      !computers.some((item) => item.id === selectedId)
    ) {
      setSelectedId(computers[0]!.id);
    }
  }, [computers, selectedId]);

  const detailQuery = useQuery({
    queryKey: ["computer_detail", selectedId],
    queryFn: async () => await client.computer.get({ computerId: selectedId }),
    enabled: selectedId.length > 0,
    refetchInterval: 5000,
  });

  const detail = detailQuery.data?.computer;
  const detailId = detail?.id;
  const detailName = detail?.name;

  useEffect(() => {
    if (detailId !== undefined && detailName !== undefined) {
      setDraftName(detailName);
    }
  }, [detailId, detailName]);

  const invalidateComputers = () => {
    void queryClient.invalidateQueries({ queryKey: ["list_computers"] });
    void queryClient.invalidateQueries({
      queryKey: ["computer_detail", selectedId],
    });
  };

  const updateMutation = useMutation({
    mutationFn: async (input: {
      readonly computerId: string;
      readonly name?: string;
      readonly defaultIsolationTier?: IsolationTier;
      readonly envPatch?: Record<string, string | null>;
    }) => await client.computer.update(input),
    onSuccess: () => {
      invalidateComputers();
    },
    onError: (error) => {
      toast.error(readErrorMessage(error, t("requestFailed")));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (computerId: string) =>
      await client.computer.revokeToken({ computerId }),
    onSuccess: () => {
      setConfirmRevokeOpen(false);
      invalidateComputers();
      toast.success(t("settings.computers.revokeSuccess"));
    },
    onError: (error) => {
      setConfirmRevokeOpen(false);
      toast.error(readErrorMessage(error, t("requestFailed")));
    },
  });

  const triggerUpdateMutation = useMutation({
    mutationFn: async (computerId: string) =>
      await client.computer.triggerUpdate({ computerId }),
    onSuccess: (result) => {
      invalidateComputers();
      if (result.status === "up_to_date") {
        toast.info(t("settings.computers.updateUpToDate"));
      } else if (result.status === "updating") {
        toast.success(
          result.activeExecCount > 0
            ? t("settings.computers.updateDraining", {
                count: result.activeExecCount,
              })
            : t("settings.computers.updateStarted")
        );
      } else {
        toast.error(result.reason ?? t("settings.computers.updateUnsupported"));
      }
    },
    onError: (error) => {
      toast.error(readErrorMessage(error, t("requestFailed")));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (computerId: string) =>
      await client.computer.delete({ computerId }),
    onSuccess: (_deleted, computerId) => {
      setConfirmDeleteOpen(false);
      setSelectedId(LOCAL_COMPUTER_ID);
      queryClient.removeQueries({
        queryKey: ["computer_detail", computerId],
      });
      void queryClient.invalidateQueries({ queryKey: ["list_computers"] });
      toast.success(t("settings.computers.deleteSuccess"));
    },
    onError: (error) => {
      setConfirmDeleteOpen(false);
      toast.error(readErrorMessage(error, t("requestFailed")));
    },
  });

  const tierItems = useMemo(
    () =>
      (detail?.supportedIsolationTiers ?? ["direct"]).map((tier) => ({
        value: tier,
        label: t(`bots.runtime.isolationTiers.${tier}`),
      })),
    [detail?.supportedIsolationTiers, t]
  );

  const trimmedName = draftName.trim();
  const nameDirty =
    detail !== undefined &&
    trimmedName.length > 0 &&
    trimmedName !== detail.name;

  const handleAddEnv = (): void => {
    const key = newEnvKey.trim();
    if (!detail || key.length === 0 || updateMutation.isPending) {
      return;
    }
    updateMutation.mutate(
      {
        computerId: detail.id,
        envPatch: { [key]: newEnvValue },
      },
      {
        onSuccess: () => {
          setNewEnvKey("");
          setNewEnvValue("");
        },
      }
    );
  };

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6 pb-8">
      <div>
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle>{t("settings.computers.title")}</SettingGroupTitle>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("settings.computers.refresh")}
              onClick={() => {
                invalidateComputers();
              }}
            >
              <RefreshCwIcon />
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPairOpen(true);
              }}
            >
              <PlusIcon />
              {t("settings.computers.pairAction")}
            </Button>
          </div>
        </SettingGroupHeader>

        <SettingGroup>
          {computers.map((computer, index) => {
            const isSelected = computer.id === selectedId;
            return (
              <Fragment key={computer.id}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem
                  render={
                    <button
                      type="button"
                      className={cn(
                        "w-full text-left",
                        isSelected && "bg-accent text-accent-foreground"
                      )}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        setSelectedId(computer.id);
                      }}
                    />
                  }
                >
                  <SettingItemContent>
                    <SettingItemTitle>
                      <span>{computer.name}</span>
                      <Badge variant="secondary">
                        {computer.isLocal
                          ? t("settings.computers.localBadge")
                          : computer.transport.toUpperCase()}
                      </Badge>
                      {computer.updateAvailable ? (
                        <Badge variant="secondary">
                          {t("settings.computers.updateAvailable")}
                        </Badge>
                      ) : null}
                    </SettingItemTitle>
                    <ComputerMetadataLine computer={computer} />
                  </SettingItemContent>
                  <SettingItemActions>
                    <StatusBadge status={computer.status} />
                  </SettingItemActions>
                </SettingItem>
              </Fragment>
            );
          })}
        </SettingGroup>
      </div>

      {detail === undefined ? null : (
        <>
          <div>
            <SettingGroupHeader>
              <h2 className="text-base font-bold">{detail.name}</h2>
            </SettingGroupHeader>

            <SettingGroup>
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("settings.computers.nameLabel")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Input
                    aria-label={t("settings.computers.nameLabel")}
                    value={draftName}
                    className="w-56 shadow-2xs"
                    onChange={(event) => {
                      setDraftName(event.target.value);
                    }}
                  />
                  {nameDirty ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={updateMutation.isPending}
                      onClick={() => {
                        updateMutation.mutate({
                          computerId: detail.id,
                          name: trimmedName,
                        });
                      }}
                    >
                      {t("settings.computers.save")}
                    </Button>
                  ) : null}
                </SettingItemActions>
              </SettingItem>

              <SettingSeparator />

              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("settings.computers.defaultIsolationTier")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Select
                    items={tierItems}
                    value={detail.defaultIsolationTier}
                    disabled={updateMutation.isPending}
                    onValueChange={(value) => {
                      if (!value || !isIsolationTier(value)) {
                        return;
                      }
                      updateMutation.mutate({
                        computerId: detail.id,
                        defaultIsolationTier: value,
                      });
                    }}
                  >
                    <SelectTrigger
                      aria-label={t("settings.computers.defaultIsolationTier")}
                      className="w-48 shadow-2xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {detail.supportedIsolationTiers.map((tier) => (
                        <SelectItem key={tier} value={tier}>
                          {t(`bots.runtime.isolationTiers.${tier}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingItemActions>
              </SettingItem>

              {detail.isLocal ? null : (
                <>
                  <SettingSeparator />
                  <SettingItem variant="muted">
                    <SettingItemContent>
                      <SettingItemTitle>
                        <span>{t("settings.computers.protocolLabel")}</span>
                        {detail.updateAvailable ? (
                          <Badge variant="secondary">
                            {t("settings.computers.updateAvailable")}
                          </Badge>
                        ) : null}
                      </SettingItemTitle>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs tabular-nums">
                        <span
                          className={
                            detail.status === "version_mismatch"
                              ? "font-medium text-warning"
                              : "text-muted-foreground"
                          }
                        >
                          {t("settings.computers.versionPair", {
                            worker:
                              detail.protocolVersion === null
                                ? "?"
                                : String(detail.protocolVersion),
                            server: String(detail.serverProtocolVersion),
                          })}
                        </span>
                        {detail.workerVersion ? (
                          <span className="text-muted-foreground">
                            {detail.workerVersion}
                          </span>
                        ) : null}
                        {detail.bundleSha256 ? (
                          <span className="text-muted-foreground">
                            {detail.bundleSha256.slice(0, 8)}
                          </span>
                        ) : null}
                      </div>
                    </SettingItemContent>
                    <SettingItemActions>
                      <Button
                        type="button"
                        variant={detail.updateAvailable ? "default" : "outline"}
                        size="sm"
                        loading={triggerUpdateMutation.isPending}
                        disabled={
                          detail.status !== "online" ||
                          !detail.canSelfUpdate ||
                          triggerUpdateMutation.isPending
                        }
                        onClick={() => {
                          triggerUpdateMutation.mutate(detail.id);
                        }}
                      >
                        <RefreshCwIcon />
                        {t("settings.computers.updateNow")}
                      </Button>
                    </SettingItemActions>
                  </SettingItem>
                </>
              )}
            </SettingGroup>
          </div>

          <div>
            <SettingGroupHeader>
              <h2 className="text-base font-bold">
                {t("settings.computers.envTitle")}
              </h2>
            </SettingGroupHeader>

            <SettingGroup>
              {detail.envKeys.map((envKey) => (
                <Fragment key={envKey}>
                  <SettingItem variant="muted">
                    <SettingItemContent>
                      <SettingItemTitle>
                        <span className="font-mono text-xs">{envKey}</span>
                      </SettingItemTitle>
                    </SettingItemContent>
                    <SettingItemActions>
                      <span className="font-mono text-xs text-muted-foreground">
                        ••••••••
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={updateMutation.isPending}
                        aria-label={`${t("settings.computers.deleteEnv")} ${envKey}`}
                        onClick={() => {
                          updateMutation.mutate({
                            computerId: detail.id,
                            envPatch: { [envKey]: null },
                          });
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </SettingItemActions>
                  </SettingItem>
                  <SettingSeparator />
                </Fragment>
              ))}

              <SettingItem variant="muted">
                <div className="flex w-full items-center gap-2">
                  <Input
                    aria-label={t("settings.computers.envKeyPlaceholder")}
                    value={newEnvKey}
                    placeholder={t("settings.computers.envKeyPlaceholder")}
                    className="w-44 font-mono text-xs shadow-2xs"
                    autoComplete="off"
                    onChange={(event) => {
                      setNewEnvKey(event.target.value);
                    }}
                  />
                  <Input
                    type="password"
                    aria-label={t("settings.computers.envValuePlaceholder")}
                    value={newEnvValue}
                    placeholder={t("settings.computers.envValuePlaceholder")}
                    className="flex-1 font-mono text-xs shadow-2xs"
                    autoComplete="off"
                    onChange={(event) => {
                      setNewEnvValue(event.target.value);
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={
                      updateMutation.isPending || newEnvKey.trim().length === 0
                    }
                    onClick={() => {
                      handleAddEnv();
                    }}
                  >
                    <PlusIcon />
                    {t("settings.computers.addEnv")}
                  </Button>
                </div>
              </SettingItem>
            </SettingGroup>
          </div>

          {detail.isLocal ? null : (
            <div>
              <SettingGroupHeader>
                <h2 className="text-base font-bold">
                  {t("settings.computers.accessTitle")}
                </h2>
              </SettingGroupHeader>

              <SettingGroup>
                <SettingItem variant="muted">
                  <SettingItemContent>
                    <SettingItemTitle>
                      {t("settings.computers.revokeToken")}
                    </SettingItemTitle>
                  </SettingItemContent>
                  <SettingItemActions>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={revokeMutation.isPending}
                      onClick={() => {
                        setConfirmRevokeOpen(true);
                      }}
                    >
                      <KeyRound />
                      {t("settings.computers.revokeToken")}
                    </Button>
                  </SettingItemActions>
                </SettingItem>
                <SettingSeparator />
                <SettingItem variant="muted">
                  <SettingItemContent>
                    <SettingItemTitle>
                      {t("settings.computers.deleteComputer")}
                    </SettingItemTitle>
                  </SettingItemContent>
                  <SettingItemActions>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={deleteMutation.isPending}
                      onClick={() => {
                        setConfirmDeleteOpen(true);
                      }}
                    >
                      <Trash2Icon />
                      {t("settings.computers.deleteComputer")}
                    </Button>
                  </SettingItemActions>
                </SettingItem>
              </SettingGroup>
            </div>
          )}
        </>
      )}

      <PairComputerDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        onPairedCreated={invalidateComputers}
      />

      <AlertDialog open={confirmRevokeOpen} onOpenChange={setConfirmRevokeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.computers.revokeConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.computers.revokeConfirmDescription", {
                name: detail?.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("settings.computers.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={revokeMutation.isPending}
              onClick={() => {
                if (detail !== undefined) {
                  revokeMutation.mutate(detail.id);
                }
              }}
            >
              {t("settings.computers.revokeToken")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.computers.deleteConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.computers.deleteConfirmDescription", {
                name: detail?.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("settings.computers.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (detail !== undefined) {
                  deleteMutation.mutate(detail.id);
                }
              }}
            >
              {t("settings.computers.deleteComputer")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
