import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { useTheme } from "@workspace/ui/blocks/theme-provider";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Slider } from "@workspace/ui/components/slider";
import { Switch } from "@workspace/ui/components/switch";
import { lockedThemeMode } from "@workspace/ui/theme";
import { useTranslation } from "react-i18next";

import { useTransparency } from "../transparency-provider";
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

/** One setting: a label and a description on the left, a select on the right. */
function SettingSelectRow<Value extends string>({
  title,
  description,
  note,
  disabled = false,
  items,
  value,
  onChange,
}: {
  title: string;
  description: string;
  note?: string;
  disabled?: boolean;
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
        <Select
          disabled={disabled}
          items={[...items]}
          onValueChange={(next) => {
            if (next !== null) {
              onChange(next);
            }
          }}
          value={value}
        >
          <SelectTrigger className="w-40 shadow-2xs">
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

function SettingSliderRow({
  label,
  value,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <>
      <SettingSeparator />
      <SettingItem variant="muted">
        <SettingItemContent>
          <SettingItemTitle>{label}</SettingItemTitle>
        </SettingItemContent>
        <SettingItemActions>
          <div className="w-40">
            <Slider
              label={label}
              showValue={false}
              value={value}
              max={max}
              onChange={(next) => {
                if (typeof next === "number") {
                  onChange(next);
                }
              }}
            />
          </div>
          <span className="w-10 text-right text-sm tabular-nums">
            {value}
            {unit}
          </span>
        </SettingItemActions>
      </SettingItem>
    </>
  );
}

function TransparencySettings() {
  const { t } = useTranslation();
  const { background, blur, enabled, level, setEnabled } = useTransparency();
  const title = t("settings.appearance.transparency.title");
  return (
    <SettingGroup className="mt-4">
      <SettingItem variant="muted">
        <SettingItemContent>
          <SettingItemTitle>{title}</SettingItemTitle>
        </SettingItemContent>
        <SettingItemActions>
          <Switch
            aria-label={title}
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </SettingItemActions>
      </SettingItem>
      {enabled && (
        <>
          <SettingSliderRow
            label={t("settings.appearance.transparency.level")}
            unit="%"
            {...level}
          />
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.appearance.transparency.image")}
              </SettingItemTitle>
              {background.error && (
                <p role="alert" className="text-destructive text-xs">
                  {t("settings.appearance.transparency.error")}
                </p>
              )}
            </SettingItemContent>
            <SettingItemActions>
              {background.hasImage && (
                <Button
                  variant="ghost"
                  disabled={background.busy}
                  onClick={() => void background.change(null)}
                >
                  {t("settings.appearance.transparency.remove")}
                </Button>
              )}
              <FileInput
                accept="image/jpeg,image/png,image/webp,image/avif"
                disabled={background.busy}
                value={[]}
                onReject={background.reject}
                onValueChange={([file]) => {
                  if (file) {
                    void background.change(file);
                  }
                }}
              >
                <FileInputTrigger
                  className={buttonVariants({ variant: "outline" })}
                >
                  {background.hasImage
                    ? t("settings.appearance.transparency.replace")
                    : t("settings.appearance.transparency.choose")}
                </FileInputTrigger>
              </FileInput>
            </SettingItemActions>
          </SettingItem>
          {background.hasImage && (
            <SettingSliderRow
              label={t("settings.appearance.transparency.blur")}
              unit="px"
              {...blur}
            />
          )}
        </>
      )}
    </SettingGroup>
  );
}

export function AppearanceSettings() {
  const { t } = useTranslation();
  const themeContext = useTheme();

  const themes = themeContext.themes.map((id) => ({
    label: t(`settings.appearance.theme.${id}`),
    value: id,
  }));

  const modePreferences = themeContext.modePreferences.map((preference) => ({
    label: t(`settings.appearance.mode.${preference}`),
    value: preference,
  }));

  const lockedMode = lockedThemeMode(themeContext.themeId);
  const modeLocked = lockedMode !== null;

  const modeNote =
    lockedMode === null
      ? undefined
      : t("settings.appearance.mode.lockedModeNote", {
          mode: t(`settings.appearance.mode.${lockedMode}`),
          theme: t(`settings.appearance.theme.${themeContext.themeId}`),
        });

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col overflow-y-auto px-2 pb-4">
      <SettingGroupHeader>
        <SettingGroupTitle>{t("settings.appearance.title")}</SettingGroupTitle>
      </SettingGroupHeader>
      <SettingGroup>
        <SettingSelectRow
          title={t("settings.appearance.theme.title")}
          description={t("settings.appearance.theme.description")}
          items={themes}
          value={themeContext.themeId}
          onChange={themeContext.setThemeId}
        />
        <SettingSeparator />
        <SettingSelectRow
          title={t("settings.appearance.mode.title")}
          description={t("settings.appearance.mode.description")}
          note={modeNote}
          disabled={modeLocked}
          items={modePreferences}
          value={themeContext.modePreference}
          onChange={themeContext.setModePreference}
        />
      </SettingGroup>
      <TransparencySettings />
    </div>
  );
}
