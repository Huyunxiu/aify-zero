import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
import { useTheme } from "@workspace/ui/blocks/theme-provider";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Slider } from "@workspace/ui/components/slider";
import {
  CUSTOM_PALETTE,
  isHexColor,
  lockedPaletteMode,
  normalizeHex,
} from "@workspace/ui/theme";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemDescription,
  SettingItemTitle,
  SettingSeparator,
} from "./setting-frame";

type Option<Value extends string> = {
  label: string;
  value: Value;
};

/** Three faces that show the active Bot Avatar Style beside its selector. */
const PREVIEW_BOT_IDS = ["preview-1", "preview-2", "preview-3"] as const;

/** One setting: a label and a description on the left, a select on the right. */
function SettingSelectRow<Value extends string>({
  title,
  description,
  note,
  disabled = false,
  extraAction,
  items,
  value,
  onChange,
}: {
  title: string;
  description: string;
  note?: string;
  disabled?: boolean;
  extraAction?: React.ReactNode;
  items: readonly Option<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <SettingItem variant="muted">
      <SettingItemContent>
        <SettingItemTitle className="line-clamp-1">{title}</SettingItemTitle>
        <SettingItemDescription>{description}</SettingItemDescription>
        {note === undefined ? null : (
          <p className="text-xs leading-normal text-muted-foreground">{note}</p>
        )}
      </SettingItemContent>
      {/* The control goes in `actions`: the description's line clamp carries
          `overflow: hidden`, which would cut off its outer shadow. */}
      <SettingItemActions>
        {extraAction}
        <Select
          disabled={disabled}
          items={items}
          onValueChange={(next) => {
            if (next !== null) {
              onChange(next);
            }
          }}
          value={value}
        >
          <SelectTrigger className="w-36 border-none shadow-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger>
            <SelectGroup>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingItemActions>
    </SettingItem>
  );
}

/** Color swatch picker paired with an editable `#rrggbb` hex input. */
function ColorControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  return (
    <div className="flex items-center gap-2">
      <div
        className="relative size-7 shrink-0 overflow-hidden rounded-md border border-border shadow-2xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
        style={{ backgroundColor: value }}
      >
        <input
          type="color"
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </div>
      <Input
        aria-label={label}
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          if (isHexColor(next)) {
            onChange(next.trim().toLowerCase());
          }
        }}
        onBlur={() => {
          const normalized = normalizeHex(draft);
          if (normalized !== null) {
            setDraft(normalized);
            onChange(normalized);
          } else {
            setDraft(value);
          }
        }}
        className="h-8 w-24 font-mono text-xs tabular-nums uppercase"
      />
    </div>
  );
}

export function AppearanceSettings() {
  const { t } = useTranslation();

  const themeContext = useTheme();
  const isCustom = themeContext.palette === CUSTOM_PALETTE;

  const themes = themeContext.themes.map((theme) => ({
    label: t(`settings.appearance.theme.${theme}`),
    value: theme,
  }));

  // The names come from the registry, so a palette cannot exist in the stylesheet and be
  // missing here. The keys are typed against the same union, which is what makes a new
  // palette a compile error until it has a label.
  const palettes = themeContext.palettes.map((palette) => ({
    label: t(`settings.appearance.palette.${palette}`),
    value: palette,
  }));

  const botAvatarStyles = themeContext.botAvatarStyles.map((style) => ({
    label: t(`settings.appearance.botAvatarStyle.${style}`),
    value: style,
  }));

  const lockedMode = lockedPaletteMode(themeContext.palette);
  const themeLocked = isCustom || lockedMode !== null;

  let themeNote: string | undefined;
  if (isCustom) {
    themeNote = t("settings.appearance.theme.customNote");
  } else if (lockedMode !== null) {
    themeNote = t("settings.appearance.theme.lockedModeNote", {
      mode: t(`settings.appearance.theme.${lockedMode}`),
      palette: t(`settings.appearance.palette.${themeContext.palette}`),
    });
  }

  return (
    <div className="mx-auto flex w-2xl flex-col">
      <SettingGroupHeader>
        <SettingGroupTitle>{t("settings.appearance.title")}</SettingGroupTitle>
      </SettingGroupHeader>
      <SettingGroup>
        <SettingSelectRow
          title={t("settings.appearance.theme.title")}
          description={t("settings.appearance.theme.description")}
          note={themeNote}
          disabled={themeLocked}
          items={themes}
          value={themeContext.theme}
          onChange={themeContext.setTheme}
        />
        <SettingSeparator />
        <SettingSelectRow
          title={t("settings.appearance.palette.title")}
          description={t("settings.appearance.palette.description")}
          extraAction={
            isCustom ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={themeContext.resetCustomPalette}
              >
                {t("settings.appearance.custom.reset")}
              </Button>
            ) : undefined
          }
          items={palettes}
          value={themeContext.palette}
          onChange={themeContext.setPalette}
        />
        <SettingSeparator />
        <SettingSelectRow
          title={t("settings.appearance.botAvatarStyle.title")}
          description={t("settings.appearance.botAvatarStyle.description")}
          extraAction={
            <div aria-hidden="true" className="flex items-center gap-1 pr-1">
              {PREVIEW_BOT_IDS.map((botId) => (
                <BotAvatar botId={botId} key={botId} name="" size="xs" />
              ))}
            </div>
          }
          items={botAvatarStyles}
          value={themeContext.botAvatarStyle}
          onChange={themeContext.setBotAvatarStyle}
        />
        {isCustom ? (
          <>
            <SettingSeparator />
            <SettingItem variant="muted">
              <SettingItemContent>
                <SettingItemTitle>
                  {t("settings.appearance.custom.background")}
                </SettingItemTitle>
              </SettingItemContent>
              <SettingItemActions>
                <ColorControl
                  label={t("settings.appearance.custom.background")}
                  value={themeContext.customPalette.background}
                  onChange={(background) =>
                    themeContext.setCustomPalette({
                      ...themeContext.customPalette,
                      background,
                    })
                  }
                />
              </SettingItemActions>
            </SettingItem>
            <SettingSeparator />
            <SettingItem variant="muted">
              <SettingItemContent>
                <SettingItemTitle>
                  {t("settings.appearance.custom.accent")}
                </SettingItemTitle>
              </SettingItemContent>
              <SettingItemActions>
                <ColorControl
                  label={t("settings.appearance.custom.accent")}
                  value={themeContext.customPalette.accent}
                  onChange={(accent) =>
                    themeContext.setCustomPalette({
                      ...themeContext.customPalette,
                      accent,
                    })
                  }
                />
              </SettingItemActions>
            </SettingItem>
            <SettingSeparator />
            <SettingItem variant="muted">
              <SettingItemContent>
                <SettingItemTitle>
                  {t("settings.appearance.custom.contrast")}
                </SettingItemTitle>
              </SettingItemContent>
              <SettingItemActions>
                <Slider
                  size="compact"
                  value={themeContext.customPalette.contrast}
                  onChange={(next) => {
                    if (typeof next === "number") {
                      themeContext.setCustomPalette({
                        ...themeContext.customPalette,
                        contrast: next,
                      });
                    }
                  }}
                  min={0}
                  max={100}
                  step={1}
                  showValue
                  valuePosition="right"
                  label={t("settings.appearance.custom.contrast")}
                  className="mb-0 w-44"
                />
              </SettingItemActions>
            </SettingItem>
          </>
        ) : null}
      </SettingGroup>
    </div>
  );
}
