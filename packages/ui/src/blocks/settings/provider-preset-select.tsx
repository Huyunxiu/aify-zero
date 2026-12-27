import {
  PROVIDER_PRESETS,
  providerPresetBaseURL,
} from "@workspace/shared/model";
import type { ProviderPreset } from "@workspace/shared/model";
import { ProviderLogo } from "@workspace/ui/blocks/provider-logo";
import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectInput,
  SelectItem,
  SelectTrigger,
} from "@workspace/ui/components/select";
import { SelectScrollArea } from "@workspace/ui/components/select-scroll-area";
import { Pencil } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

/** 下拉里的一行：一个预设，或者「自定义」。 */
interface PresetOption {
  id: string;
  name: string;
  preset?: ProviderPreset;
}

/** Custom row id. Preset ids are never equal to this value. */
const CUSTOM_ID = "__custom__";

/** 预设的图标；自定义行没有品牌图，用铅笔表示自己填。 */
function PresetMark(props: { preset?: ProviderPreset; name: string }) {
  if (!props.preset) {
    return <Pencil className="size-4 shrink-0 text-muted-foreground" />;
  }
  return (
    <ProviderLogo
      baseURL={providerPresetBaseURL(props.preset)}
      name={props.name}
      protocol={props.preset.defaultProtocol}
    />
  );
}

/**
 * 供应商预设选择器。
 *
 * 输入框兼作搜索：名字、id 和 API 地址都能匹配。选「自定义」只清掉预设身份，
 * 已经填进表单的内容留着，方便在预设基础上改。
 */
export function ProviderPresetSelect(props: {
  presetId: string | undefined;
  onSelect: (presetId: string | undefined) => void;
}) {
  const { t } = useTranslation();

  const custom = useMemo<PresetOption>(
    () => ({ id: CUSTOM_ID, name: t("settings.provider.custom") }),
    [t]
  );
  const items = useMemo<PresetOption[]>(
    () => [
      ...PROVIDER_PRESETS.map((preset) => ({
        id: preset.id,
        name: preset.name,
        preset,
      })),
      custom,
    ],
    [custom]
  );

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );

  const selectItems = useMemo(
    () =>
      items.map((item) => ({
        keywords: [
          item.id === CUSTOM_ID ? "" : item.id,
          ...(item.preset?.protocols.map((entry) => entry.baseURL) ?? []),
        ].filter(Boolean),
        label: item.name,
        value: item.id,
      })),
    [items]
  );

  const value =
    items.find((item) => item.id === (props.presetId ?? CUSTOM_ID)) ?? custom;
  const isCustom = value.id === CUSTOM_ID;

  return (
    <Select
      filter={(item, needle) => {
        const q = needle.trim().toLowerCase();
        if (q.length === 0) {
          return true;
        }
        const option =
          typeof item.value === "string" ? itemById.get(item.value) : undefined;
        return option
          ? option.name.toLowerCase().includes(q) ||
              (option.id !== CUSTOM_ID &&
                option.id.toLowerCase().includes(q)) ||
              (option.preset?.protocols.some((entry) =>
                entry.baseURL.toLowerCase().includes(q)
              ) ??
                false)
          : false;
      }}
      items={selectItems}
      onValueChange={(nextId) => {
        if (typeof nextId === "string") {
          props.onSelect(nextId === CUSTOM_ID ? undefined : nextId);
        }
      }}
      value={value.id}
    >
      <SelectTrigger
        aria-label={`${t("settings.provider.preset")}: ${value.name}`}
        className="w-full justify-start gap-2 hover:bg-muted/40"
      >
        <PresetMark name={value.name} preset={value.preset} />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-left",
            isCustom && "text-muted-foreground"
          )}
        >
          {value.name}
        </span>
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="flex w-(--anchor-width) flex-col overflow-hidden"
      >
        <SelectInput
          aria-label={t("settings.provider.presetPlaceholder")}
          placeholder={t("settings.provider.presetPlaceholder")}
        />
        <SelectEmpty>{t("settings.provider.noPresetMatches")}</SelectEmpty>
        <SelectScrollArea>
          {items.map((item) => (
            <SelectItem key={item.id} label={item.name} value={item.id}>
              <PresetMark name={item.name} preset={item.preset} />
              <span
                className={cn(
                  "truncate",
                  item.id === CUSTOM_ID && "text-muted-foreground"
                )}
              >
                {item.name}
              </span>
            </SelectItem>
          ))}
        </SelectScrollArea>
      </SelectContent>
    </Select>
  );
}
