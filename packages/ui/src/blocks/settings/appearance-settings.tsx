import { useTheme } from "@workspace/ui/blocks/theme-provider";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { lockedThemeMode } from "@workspace/ui/theme";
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
          <SelectTrigger className="w-40 border-none shadow-xs">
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
    <div className="mx-auto flex w-2xl flex-col">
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
    </div>
  );
}
