import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type {
  CapabilityScope,
  ConfigFieldValue,
  ScopedConfigFieldView,
} from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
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
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { toast } from "@workspace/ui/components/toast";
import {
  BotIcon,
  FolderIcon,
  KeyRound,
  LockIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UserCog,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { invalidatePluginQueries } from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginScopeOption = {
  readonly id: string;
  readonly name: string;
};

export type PluginConfigTabProps = {
  readonly plugin: PluginOverviewItem;
  /**
   * Reserved for a repository-local Plugin that has no Install Record. Such a
   * Plugin is addressed by `canonicalId` alone.
   */
  readonly canonicalId?: string;
  readonly bots: readonly PluginScopeOption[];
  readonly projects: readonly PluginScopeOption[];
  readonly scope: CapabilityScope;
  readonly botId: string | undefined;
  readonly projectId: string | undefined;
  readonly onScopeChange: (scope: CapabilityScope) => void;
  readonly onBotIdChange: (botId: string) => void;
  readonly onProjectIdChange: (projectId: string) => void;
};

function resolveOriginBadge(origin: ScopedConfigFieldView["valueOrigin"]):
  | {
      readonly key:
        | "capabilities.plugins.drawer.config.originDefault"
        | "capabilities.plugins.drawer.config.originRepo"
        | "capabilities.plugins.drawer.config.originLocal";
    }
  | {
      readonly key: "capabilities.plugins.drawer.config.inheritedFrom";
      readonly scopeKey:
        | "capabilities.plugins.drawer.scope.operator"
        | "capabilities.plugins.drawer.scope.bot";
    }
  | null {
  switch (origin) {
    case "default": {
      return { key: "capabilities.plugins.drawer.config.originDefault" };
    }
    case "operator": {
      return {
        key: "capabilities.plugins.drawer.config.inheritedFrom",
        scopeKey: "capabilities.plugins.drawer.scope.operator",
      };
    }
    case "bot": {
      return {
        key: "capabilities.plugins.drawer.config.inheritedFrom",
        scopeKey: "capabilities.plugins.drawer.scope.bot",
      };
    }
    case "project-repo": {
      return { key: "capabilities.plugins.drawer.config.originRepo" };
    }
    case "project-local": {
      return { key: "capabilities.plugins.drawer.config.originLocal" };
    }
    case "unset": {
      return null;
    }
    default: {
      const unreachable: never = origin;
      return unreachable;
    }
  }
}

function ConfigFieldRow({
  field,
  scope,
  isSaving,
  onSave,
  onReset,
}: {
  readonly field: ScopedConfigFieldView;
  readonly scope: CapabilityScope;
  readonly isSaving: boolean;
  readonly onSave: (key: string, value: ConfigFieldValue) => void;
  readonly onReset: (key: string) => void;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const isOverridden = field.localValue !== undefined;
  const effectiveString =
    field.spec.type === "string[]"
      ? Array.isArray(field.effectiveValue)
        ? field.effectiveValue.join("\n")
        : ""
      : field.effectiveValue === undefined
        ? ""
        : String(field.effectiveValue);

  const [draft, setDraft] = useState(effectiveString);

  useEffect(() => {
    setDraft(effectiveString);
  }, [effectiveString, field.key, scope]);

  const originInfo = isOverridden
    ? null
    : resolveOriginBadge(field.valueOrigin);
  const originLabel =
    originInfo === null
      ? null
      : "scopeKey" in originInfo
        ? t(originInfo.key, { scope: t(originInfo.scopeKey) })
        : t(originInfo.key);
  const isDirty = draft !== effectiveString;

  const commitDraft = () => {
    if (field.spec.type === "number") {
      const trimmed = draft.trim();
      if (trimmed === "") {
        if (isOverridden) {
          onReset(field.key);
        }
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        return;
      }
      onSave(field.key, parsed);
      return;
    }
    if (field.spec.type === "string[]") {
      const items = draft
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      onSave(field.key, items);
      return;
    }
    onSave(field.key, draft);
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-lg border px-3 py-2.5",
        isOverridden
          ? "border-primary/40 bg-primary/5"
          : "border-border bg-card"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <label className="font-medium text-sm" htmlFor={fieldId}>
            {field.spec.title ?? field.key}
          </label>
          {field.spec.title && field.spec.title !== field.key ? (
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground text-xs">
              {field.key}
            </code>
          ) : null}
          {field.spec.required ? (
            <Badge className="font-normal" variant="secondary">
              {t("capabilities.plugins.drawer.config.required")}
            </Badge>
          ) : null}
          {field.deprecated ? (
            <Badge className="font-normal" variant="outline">
              {t("capabilities.plugins.drawer.config.deprecated")}
            </Badge>
          ) : null}
          {isOverridden ? (
            <Badge className="font-normal" variant="default">
              {t("capabilities.plugins.drawer.config.overridden")}
            </Badge>
          ) : originLabel ? (
            <Badge className="font-normal" variant="outline">
              {originLabel}
            </Badge>
          ) : null}
        </div>

        {isOverridden ? (
          <Button
            disabled={isSaving}
            onClick={() => {
              onReset(field.key);
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <RotateCcwIcon aria-hidden className="size-3" />
            {t("capabilities.plugins.drawer.config.resetInherited")}
          </Button>
        ) : null}
      </div>

      {field.spec.description ? (
        <p className="text-muted-foreground text-xs">
          {field.spec.description}
        </p>
      ) : null}

      {field.spec.type === "boolean" ? (
        <div className="flex items-center justify-between">
          <span className="font-mono text-muted-foreground text-xs">
            {String(Boolean(field.effectiveValue))}
          </span>
          <Switch
            aria-label={field.spec.title ?? field.key}
            checked={Boolean(field.effectiveValue)}
            disabled={isSaving || field.deprecated}
            id={fieldId}
            onCheckedChange={(checked) => {
              onSave(field.key, checked);
            }}
          />
        </div>
      ) : field.spec.type === "enum" && field.spec.values ? (
        <div className="flex flex-wrap gap-1.5">
          {field.spec.values.map((option) => {
            const active = field.effectiveValue === option;
            return (
              <Button
                disabled={isSaving || field.deprecated}
                key={option}
                onClick={() => {
                  onSave(field.key, option);
                }}
                size="sm"
                type="button"
                variant={active ? "default" : "outline"}
              >
                {option}
              </Button>
            );
          })}
        </div>
      ) : field.spec.type === "string[]" ? (
        <div className="flex flex-col gap-2">
          <Textarea
            className="min-h-16 font-mono text-xs"
            disabled={isSaving || field.deprecated}
            id={fieldId}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            placeholder={t(
              "capabilities.plugins.drawer.config.listPlaceholder"
            )}
            spellCheck={false}
            value={draft}
          />
          {isDirty ? (
            <div className="flex justify-end">
              <Button
                disabled={isSaving}
                onClick={commitDraft}
                size="sm"
                type="button"
              >
                {t("capabilities.plugins.drawer.config.save")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Input
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            className="h-8 font-mono text-xs"
            disabled={isSaving || field.deprecated}
            id={fieldId}
            inputMode={field.spec.type === "number" ? "decimal" : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            placeholder={
              field.spec.format === "url"
                ? "https://…"
                : field.spec.format === "directory" ||
                    field.spec.format === "path"
                  ? "/path/to/…"
                  : undefined
            }
            spellCheck={false}
            type={field.spec.type === "number" ? "number" : "text"}
            value={draft}
          />
          {isDirty ? (
            <Button
              disabled={isSaving}
              onClick={commitDraft}
              size="sm"
              type="button"
            >
              {t("capabilities.plugins.drawer.config.save")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function SecretFieldRow({
  field,
  scope,
  isSaving,
  onSaveSecret,
  onDeleteSecret,
}: {
  readonly field: ScopedConfigFieldView;
  readonly scope: CapabilityScope;
  readonly isSaving: boolean;
  readonly onSaveSecret: (
    key: string,
    payload:
      | { readonly mode: "encrypted"; readonly value: string }
      | { readonly mode: "env"; readonly envVarName: string }
  ) => Promise<void>;
  readonly onDeleteSecret: (key: string) => void;
}) {
  const { t } = useTranslation();
  const status = field.secretStatus ?? {
    configured: false,
    mode: "unset" as const,
  };
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<"encrypted" | "env">(
    status.mode === "env" ? "env" : "encrypted"
  );
  const [draft, setDraft] = useState("");
  const inputId = useId();

  const hasLocalSecret =
    status.configured && status.sourceScope === scope && !status.inheritedFrom;

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    try {
      await onSaveSecret(
        field.key,
        mode === "encrypted"
          ? { mode: "encrypted", value: trimmed }
          : { mode: "env", envVarName: trimmed }
      );
      setDraft("");
      setEditing(false);
    } catch {
      // Error surfaced via mutation handler.
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-3",
        status.blockedByUrlOverride
          ? "border-warning/40 bg-warning/5"
          : "border-border bg-muted/30"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <KeyRound
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <label className="font-medium text-sm" htmlFor={inputId}>
            {field.spec.title ?? field.key}
          </label>
          {field.spec.title && field.spec.title !== field.key ? (
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground text-xs">
              {field.key}
            </code>
          ) : null}
          {status.inheritedFrom ? (
            <Badge className="font-normal" variant="outline">
              {t("capabilities.plugins.drawer.config.inheritedFrom", {
                scope: t(
                  `capabilities.plugins.drawer.scope.${status.inheritedFrom}`
                ),
              })}
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {status.mode === "encrypted" ? (
            <Badge
              className="border-success/30 bg-success/10 font-normal text-success"
              variant="outline"
            >
              <LockIcon aria-hidden className="size-3" />
              {t("capabilities.plugins.drawer.config.secretHosted")}
            </Badge>
          ) : status.mode === "env" && status.envVarName ? (
            <Badge
              className="border-success/30 bg-success/10 font-normal text-success"
              variant="outline"
            >
              <LockIcon aria-hidden className="size-3" />
              {t("capabilities.plugins.drawer.config.secretEnv", {
                name: status.envVarName,
              })}
            </Badge>
          ) : (
            <Badge
              className="border-warning/30 bg-warning/10 font-normal text-warning"
              variant="outline"
            >
              {status.blockedByUrlOverride
                ? t("capabilities.plugins.drawer.config.secretBlocked")
                : t("capabilities.plugins.drawer.config.secretUnset")}
            </Badge>
          )}

          {hasLocalSecret ? (
            <Button
              disabled={isSaving}
              onClick={() => {
                onDeleteSecret(field.key);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("capabilities.plugins.drawer.config.secretClear")}
            </Button>
          ) : null}

          <Button
            disabled={isSaving || field.deprecated}
            onClick={() => {
              setEditing((prev) => {
                const next = !prev;
                if (next) {
                  setMode(status.mode === "env" ? "env" : "encrypted");
                  setDraft(
                    status.mode === "env" ? (status.envVarName ?? "") : ""
                  );
                } else {
                  setDraft("");
                }
                return next;
              });
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {editing
              ? t("bots.actions.cancel")
              : status.configured
                ? t("capabilities.plugins.drawer.config.secretReplace")
                : t("capabilities.plugins.drawer.config.secretSet")}
          </Button>
        </div>
      </div>

      {field.spec.description ? (
        <p className="text-muted-foreground text-xs">
          {field.spec.description}
        </p>
      ) : null}

      {editing ? (
        <form
          data-slot="plugin-secret-form"
          className="flex flex-col gap-2 rounded-md border border-border bg-background p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <SegmentedControl
            onValueChange={(next) => {
              if (next === "encrypted" || next === "env") {
                setMode(next);
                setDraft("");
              }
            }}
            size="sm"
            value={mode}
          >
            <SegmentedControlItem value="encrypted">
              {t("capabilities.plugins.drawer.config.secretModeEncrypted")}
            </SegmentedControlItem>
            <SegmentedControlItem value="env">
              {t("capabilities.plugins.drawer.config.secretModeEnv")}
            </SegmentedControlItem>
          </SegmentedControl>

          <div className="flex items-center gap-2">
            <Input
              aria-label={field.spec.title ?? field.key}
              autoCapitalize="none"
              autoComplete="new-password"
              autoCorrect="off"
              className="h-8 font-mono text-xs"
              id={inputId}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              placeholder={
                mode === "encrypted"
                  ? t(
                      "capabilities.plugins.drawer.config.secretValuePlaceholder"
                    )
                  : t("capabilities.plugins.drawer.config.secretEnvPlaceholder")
              }
              spellCheck={false}
              type={mode === "encrypted" ? "password" : "text"}
              value={draft}
            />
            <Button
              disabled={isSaving || draft.trim().length === 0}
              size="sm"
              type="submit"
            >
              {t("capabilities.plugins.drawer.config.save")}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** Three-tier host-native flat Config & Managed Secret editor for one installed Plugin. */
export function PluginConfigTab({
  plugin,
  canonicalId,
  bots,
  projects,
  scope,
  botId,
  projectId,
  onScopeChange,
  onBotIdChange,
  onProjectIdChange,
}: PluginConfigTabProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const resolvedScopeId =
    scope === "operator" ? "operator" : scope === "bot" ? botId : projectId;
  const canQuery =
    scope === "operator" ||
    (resolvedScopeId !== undefined && resolvedScopeId.length > 0);

  // A repository-local Plugin has no Install Record: address it by canonicalId.
  const targetKey = canonicalId ?? plugin.record.canonicalId;
  const targetIdentity =
    canonicalId === undefined
      ? { installId: plugin.record.installId }
      : { canonicalId };

  const configQuery = useQuery({
    queryKey: ["plugin-config", targetKey, scope, resolvedScopeId ?? ""],
    enabled: canQuery,
    queryFn: async () =>
      await client.plugin.getConfig({
        ...targetIdentity,
        scope,
        ...(scope === "operator" || !resolvedScopeId
          ? {}
          : { scopeId: resolvedScopeId }),
      }),
  });

  const targetPayload = {
    ...targetIdentity,
    scope,
    ...(scope === "operator" || !resolvedScopeId
      ? {}
      : { scopeId: resolvedScopeId }),
  };

  const setConfigMutation = useMutation({
    mutationFn: async (input: { key: string; value: ConfigFieldValue }) =>
      await client.plugin.setConfig({ ...targetPayload, ...input }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.drawer.config.saved"),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const deleteConfigMutation = useMutation({
    mutationFn: async (key: string) =>
      await client.plugin.deleteConfig({ ...targetPayload, key }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const setSecretMutation = useMutation({
    mutationFn: async (
      input:
        | { key: string; mode: "encrypted"; value: string }
        | { key: string; mode: "env"; envVarName: string }
    ) => await client.plugin.setSecret({ ...targetPayload, ...input }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.drawer.config.saved"),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const deleteSecretMutation = useMutation({
    mutationFn: async (key: string) =>
      await client.plugin.deleteSecret({ ...targetPayload, key }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const confirmUrlBreakerMutation = useMutation({
    mutationFn: async (urlFingerprint: string) => {
      if (scope === "operator" || !resolvedScopeId) {
        return;
      }
      await client.plugin.confirmUrlSecretInheritance({
        ...targetIdentity,
        scope,
        scopeId: resolvedScopeId,
        urlFingerprint,
      });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t(
          "capabilities.plugins.drawer.config.urlBreakerConfirmed"
        ),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const isMutating =
    setConfigMutation.isPending ||
    deleteConfigMutation.isPending ||
    setSecretMutation.isPending ||
    deleteSecretMutation.isPending ||
    confirmUrlBreakerMutation.isPending;

  const fields = configQuery.data?.fields ?? [];
  const plainFields = fields.filter((field) => field.spec.secret !== true);
  const secretFields = fields.filter((field) => field.spec.secret === true);
  const breaker = configQuery.data?.urlCircuitBreaker;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          onValueChange={(next) => {
            if (next === "operator" || next === "bot" || next === "project") {
              onScopeChange(next);
            }
          }}
          size="sm"
          value={scope}
        >
          <SegmentedControlItem className="gap-1.5" value="operator">
            <UserCog aria-hidden className="size-3.5" />
            {t("capabilities.plugins.drawer.scope.operator")}
          </SegmentedControlItem>
          <SegmentedControlItem className="gap-1.5" value="bot">
            <BotIcon aria-hidden className="size-3.5" />
            {t("capabilities.plugins.drawer.scope.bot")}
          </SegmentedControlItem>
          <SegmentedControlItem className="gap-1.5" value="project">
            <FolderIcon aria-hidden className="size-3.5" />
            {t("capabilities.plugins.drawer.scope.project")}
          </SegmentedControlItem>
        </SegmentedControl>

        {scope === "bot" ? (
          bots.length === 0 ? (
            <span className="text-muted-foreground text-xs">
              {t("capabilities.plugins.drawer.scope.noBots")}
            </span>
          ) : (
            <Select
              items={bots.map((item) => ({ value: item.id, label: item.name }))}
              onValueChange={(value) => {
                if (value) {
                  onBotIdChange(value);
                }
              }}
              value={botId ?? null}
            >
              <SelectTrigger
                aria-label={t("capabilities.plugins.drawer.scope.selectBot")}
                className="h-8 w-44 text-xs"
              >
                <SelectValue
                  placeholder={t("capabilities.plugins.drawer.scope.selectBot")}
                />
              </SelectTrigger>
              <SelectContent>
                {bots.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        ) : null}

        {scope === "project" ? (
          projects.length === 0 ? (
            <span className="text-muted-foreground text-xs">
              {t("capabilities.plugins.drawer.scope.noProjects")}
            </span>
          ) : (
            <Select
              items={projects.map((item) => ({
                value: item.id,
                label: item.name,
              }))}
              onValueChange={(value) => {
                if (value) {
                  onProjectIdChange(value);
                }
              }}
              value={projectId ?? null}
            >
              <SelectTrigger
                aria-label={t(
                  "capabilities.plugins.drawer.scope.selectProject"
                )}
                className="h-8 w-48 text-xs"
              >
                <SelectValue
                  placeholder={t(
                    "capabilities.plugins.drawer.scope.selectProject"
                  )}
                />
              </SelectTrigger>
              <SelectContent>
                {projects.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        ) : null}
      </div>

      {breaker?.active ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs",
            breaker.confirmed
              ? "border-success/30 bg-success/10"
              : "border-warning/40 bg-warning/10"
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {breaker.confirmed ? (
              <ShieldCheckIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-success"
              />
            ) : (
              <TriangleAlertIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-warning"
              />
            )}
            <div className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground">
                {breaker.confirmed
                  ? t("capabilities.plugins.drawer.config.urlBreakerConfirmed")
                  : t("capabilities.plugins.drawer.config.urlBreakerTitle")}
              </span>
              {breaker.confirmed ? null : (
                <span className="text-muted-foreground">
                  {t("capabilities.plugins.drawer.config.urlBreakerBody", {
                    keys: breaker.overridingKeys.join(", "),
                  })}
                </span>
              )}
            </div>
          </div>

          {!breaker.confirmed && breaker.urlFingerprint ? (
            <Button
              disabled={isMutating}
              onClick={() => {
                confirmUrlBreakerMutation.mutate(breaker.urlFingerprint!);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("capabilities.plugins.drawer.config.urlBreakerConfirm")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {configQuery.isLoading ? (
        <div className="py-6 text-center text-muted-foreground text-sm">
          {t("capabilities.loading")}
        </div>
      ) : !canQuery ? (
        <div className="rounded-lg border border-border bg-muted/20 px-3 py-4 text-center text-muted-foreground text-xs">
          {scope === "bot"
            ? t("capabilities.plugins.drawer.scope.selectBot")
            : t("capabilities.plugins.drawer.scope.selectProject")}
        </div>
      ) : fields.length === 0 ? (
        <div className="rounded-lg border border-border bg-muted/20 px-3 py-6 text-center text-muted-foreground text-sm">
          {t("capabilities.plugins.drawer.config.empty")}
        </div>
      ) : (
        <>
          {plainFields.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {t("capabilities.plugins.drawer.config.fieldsTitle")}
              </h3>
              {plainFields.map((field) => (
                <ConfigFieldRow
                  field={field}
                  isSaving={isMutating}
                  key={field.key}
                  onReset={(key) => {
                    deleteConfigMutation.mutate(key);
                  }}
                  onSave={(key, value) => {
                    setConfigMutation.mutate({ key, value });
                  }}
                  scope={scope}
                />
              ))}
            </section>
          ) : null}

          {secretFields.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {t("capabilities.plugins.drawer.config.secretsTitle")}
              </h3>
              {secretFields.map((field) => (
                <SecretFieldRow
                  field={field}
                  isSaving={isMutating}
                  key={field.key}
                  onDeleteSecret={(key) => {
                    deleteSecretMutation.mutate(key);
                  }}
                  onSaveSecret={async (key, payload) => {
                    await setSecretMutation.mutateAsync({ key, ...payload });
                  }}
                  scope={scope}
                />
              ))}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
