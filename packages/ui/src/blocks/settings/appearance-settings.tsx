import { useTheme } from "@workspace/ui/blocks/theme-provider";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { isDerivedMode } from "@workspace/ui/theme";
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
  items,
  value,
  onChange,
}: {
  title: string;
  description: string;
  note?: string;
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

export function AppearanceSettings() {
  const { t } = useTranslation();

  const themeContext = useTheme();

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

  /**
   * A palette that publishes one mode has the other written for it. Say so rather than
   * present the derived colours as the author's.
   */
  const paletteNote = isDerivedMode(
    themeContext.palette,
    themeContext.resolvedTheme
  )
    ? t("settings.appearance.palette.derivedMode", {
        palette: t(`settings.appearance.palette.${themeContext.palette}`),
      })
    : undefined;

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
          value={themeContext.theme}
          onChange={themeContext.setTheme}
        />
        <SettingSeparator />
        <SettingSelectRow
          title={t("settings.appearance.palette.title")}
          description={t("settings.appearance.palette.description")}
          note={paletteNote}
          items={palettes}
          value={themeContext.palette}
          onChange={themeContext.setPalette}
        />
      </SettingGroup>
    </div>
  );
}
