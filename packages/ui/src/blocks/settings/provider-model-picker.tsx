import { ModelLogo } from "@workspace/ui/blocks/model-logo";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { formatContext } from "@workspace/ui/lib/context-window";
import { client } from "@workspace/ui/lib/orpc";
import { PlusIcon, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";

type SettingsData = Awaited<ReturnType<typeof client.setting.get>>;
export type ProviderModelRow =
  SettingsData["providers"][number]["models"][number];
type ListedModel = Awaited<
  ReturnType<typeof client.setting.listModels>
>["models"][number];
export type ProviderModelRequest = Parameters<
  typeof client.setting.listModels
>[0];

export type ProviderModelCatalog = {
  error: string;
  models: readonly ListedModel[];
  phase: "idle" | "loading" | "ready" | "error";
  retry: () => void;
};

function listedModelRow(listed: ListedModel): ProviderModelRow {
  // The model schema needs both modality lists. A partial answer stays unset.
  const modalities =
    listed.input === undefined || listed.output === undefined
      ? undefined
      : {
          input: [...listed.input],
          output: [...listed.output],
        };

  return {
    active: true,
    id: listed.id,
    name: listed.name,
    ...(modalities === undefined ? {} : { modalities }),
    ...(listed.context === undefined
      ? {}
      : { limit: { context: listed.context } }),
  };
}

function manualModelRow(id: string): ProviderModelRow {
  return { active: true, id, name: id };
}

export function useProviderModelCatalog(source: ProviderModelRequest): {
  catalog: ProviderModelCatalog;
  ensure: () => void;
  reset: () => void;
} {
  const [phase, setPhase] = useState<ProviderModelCatalog["phase"]>("idle");
  const [models, setModels] = useState<ListedModel[]>([]);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);
  const loadedKey = useRef<string | null>(null);
  const configKey = JSON.stringify([
    source.baseURL,
    source.apiKey,
    source.apiKeyEnv,
    source.headers ?? {},
  ]);

  const load = useCallback(async () => {
    const sequence = ++requestSeq.current;
    loadedKey.current = configKey;
    setPhase("loading");
    setError("");
    try {
      const { models: listed } = await client.setting.listModels(source);
      if (sequence !== requestSeq.current) {
        return;
      }
      setModels(listed);
      setPhase("ready");
    } catch (loadError: unknown) {
      if (sequence !== requestSeq.current) {
        return;
      }
      setError(
        loadError instanceof Error ? loadError.message : String(loadError)
      );
      setPhase("error");
    }
  }, [configKey, source]);

  const ensure = useCallback(() => {
    if (loadedKey.current === configKey) {
      return;
    }
    void load();
  }, [configKey, load]);

  const retry = useCallback(() => {
    void load();
  }, [load]);

  const reset = useCallback(() => {
    requestSeq.current += 1;
    loadedKey.current = null;
    setModels([]);
    setError("");
    setPhase("idle");
  }, []);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      // StrictMode remounts effects; let the next ensure fetch again.
      loadedKey.current = null;
    },
    []
  );

  return {
    catalog: { error, models, phase, retry },
    ensure,
    reset,
  };
}

export function ProviderModelPicker(props: {
  catalog: ProviderModelCatalog;
  unavailableIds?: readonly string[];
  selected: readonly ProviderModelRow[];
  onSelectedChange: (models: ProviderModelRow[]) => void;
  showDefault?: boolean;
  defaultModelId?: string;
  onDefaultModelIdChange?: (modelId: string) => void;
  providerIcon?: string;
  searchRef?: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const { catalog } = props;
  const { error, models, phase, retry } = catalog;

  const unavailable = new Set(props.unavailableIds);
  const selectedIds = new Set(props.selected.map((model) => model.id));
  const needle = query.trim();
  const needleLower = needle.toLowerCase();
  const listed = models.filter((model) => !unavailable.has(model.id));
  const visible = listed.filter(
    (model) =>
      needleLower.length === 0 ||
      model.id.toLowerCase().includes(needleLower) ||
      model.name.toLowerCase().includes(needleLower)
  );
  const knownIds = new Set([
    ...models.map((model) => model.id),
    ...unavailable,
    ...selectedIds,
  ]);
  const showManual = needle.length > 0 && !knownIds.has(needle);
  const allVisibleSelected =
    visible.length > 0 && visible.every((model) => selectedIds.has(model.id));
  const currentDefault = props.selected.find(
    (model) => model.id === props.defaultModelId
  );

  const toggle = (model: ListedModel) => {
    if (selectedIds.has(model.id)) {
      props.onSelectedChange(
        props.selected.filter((entry) => entry.id !== model.id)
      );
      return;
    }
    props.onSelectedChange([...props.selected, listedModelRow(model)]);
  };

  const remove = (id: string) => {
    props.onSelectedChange(props.selected.filter((entry) => entry.id !== id));
  };

  const selectAll = () => {
    const additions = visible
      .filter((model) => !selectedIds.has(model.id))
      .map(listedModelRow);
    if (additions.length === 0) {
      return;
    }
    props.onSelectedChange([...props.selected, ...additions]);
  };

  const addManual = () => {
    if (!showManual) {
      return;
    }
    props.onSelectedChange([...props.selected, manualModelRow(needle)]);
    setQuery("");
  };

  if (phase === "idle") {
    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("settings.provider.searchModels")}
          autoFocus
          ref={props.searchRef}
          className="h-8"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && showManual) {
              event.preventDefault();
              addManual();
            }
          }}
          placeholder={t("settings.provider.searchModels")}
          spellCheck={false}
          value={query}
        />
        {phase === "ready" && visible.length > 0 ? (
          <Button
            disabled={allVisibleSelected}
            onClick={selectAll}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("settings.provider.selectAllResults")}
          </Button>
        ) : null}
      </div>

      {showManual ? (
        <Button
          className="w-full justify-start"
          onClick={addManual}
          size="sm"
          type="button"
          variant="ghost"
        >
          <PlusIcon />
          {t("settings.provider.useModelId", { id: needle })}
        </Button>
      ) : null}

      {props.selected.length > 0 ? (
        <ul
          aria-label={t("settings.provider.selectedModels")}
          className="flex flex-wrap gap-1.5"
        >
          {props.selected.map((model) => (
            <li
              className="flex h-6 max-w-56 items-center gap-1 rounded-md border border-border bg-secondary/60 pr-0.5 pl-2 text-xs"
              key={model.id}
              title={
                model.name === model.id
                  ? model.name
                  : `${model.name} — ${model.id}`
              }
            >
              <span className="truncate">{model.name}</span>
              <Button
                aria-label={t("settings.provider.removeModel", {
                  name: model.name,
                })}
                className="size-4 text-muted-foreground hover:text-foreground"
                onClick={() => remove(model.id)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <X className="size-3" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {props.showDefault &&
      props.selected.length > 0 &&
      props.onDefaultModelIdChange ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground text-xs">
            {t("settings.provider.defaultModelForNewSessions")}
          </span>
          <Select
            items={props.selected.map((model) => ({
              label: model.name,
              value: model.id,
            }))}
            onValueChange={(value) => {
              if (typeof value === "string") {
                props.onDefaultModelIdChange?.(value);
              }
            }}
            value={currentDefault?.id}
          >
            <SelectTrigger
              aria-label={t("settings.provider.defaultModelForNewSessions")}
              className="h-7 max-w-56"
              size="sm"
            >
              <span className="truncate">{currentDefault?.name}</span>
            </SelectTrigger>
            <SelectContent align="end">
              {props.selected.map((model) => (
                <SelectItem key={model.id} label={model.name} value={model.id}>
                  {model.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {phase === "loading" ? (
        <output className="flex items-center gap-2 py-3 text-muted-foreground text-xs">
          <Spinner />
          {t("settings.provider.fetchingModels")}
        </output>
      ) : phase === "error" ? (
        <div className="flex flex-wrap items-center gap-2 py-1">
          <p className="min-w-0 flex-1 text-destructive text-xs" role="alert">
            {error}
          </p>
          <Button onClick={retry} size="xs" type="button" variant="ghost">
            <RefreshCw />
            {t("settings.provider.retry")}
          </Button>
        </div>
      ) : visible.length === 0 ? (
        showManual ? null : (
          <p className="py-2 text-muted-foreground text-xs">
            {listed.length === 0
              ? t("settings.provider.allAdded")
              : t("settings.provider.noMatches")}
          </p>
        )
      ) : (
        <div className="max-h-64 scroll-fade overflow-y-auto">
          {visible.map((model) => (
            <label
              className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-accent hover:text-accent-foreground"
              key={model.id}
            >
              <Checkbox
                checked={selectedIds.has(model.id)}
                onCheckedChange={() => toggle(model)}
              />
              <ModelLogo
                className="size-4"
                model={model.name}
                providerIcon={props.providerIcon}
              />
              <span className="truncate text-sm">{model.name}</span>
              {model.name === model.id ? null : (
                <span className="truncate font-mono text-muted-foreground text-xs">
                  {model.id}
                </span>
              )}
              {model.context === undefined ? null : (
                <span className="ml-auto shrink-0 text-muted-foreground text-xs tabular-nums">
                  {formatContext(model.context)}
                </span>
              )}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
