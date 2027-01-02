import type { IconComponent } from "@workspace/ui/icons";
import {
  BookOpen,
  Keyboard,
  Package,
  Palette,
  SquareTerminalIcon,
  UserCog,
} from "@workspace/ui/icons";

export type SettingsSection = {
  readonly icon: IconComponent;
  readonly titleKey:
    | "settings.general.title"
    | "settings.appearance.title"
    | "settings.memory.title"
    | "settings.shortcuts.title"
    | "settings.provider.title"
    | "settings.computers.title";
  readonly to:
    | "/settings/general"
    | "/settings/appearance"
    | "/settings/memory"
    | "/settings/shortcuts"
    | "/settings/provider"
    | "/settings/computers";
};

/**
 * Every section of settings, in the order the sidebar shows them.
 *
 * A section is a route, not a tab: its address is the one a reader can send to
 * someone else, and the back button walks them one by one.
 */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    icon: UserCog,
    titleKey: "settings.general.title",
    to: "/settings/general",
  },
  {
    icon: Palette,
    titleKey: "settings.appearance.title",
    to: "/settings/appearance",
  },
  {
    icon: BookOpen,
    titleKey: "settings.memory.title",
    to: "/settings/memory",
  },
  {
    icon: Keyboard,
    titleKey: "settings.shortcuts.title",
    to: "/settings/shortcuts",
  },
  {
    icon: Package,
    titleKey: "settings.provider.title",
    to: "/settings/provider",
  },
  {
    icon: SquareTerminalIcon,
    titleKey: "settings.computers.title",
    to: "/settings/computers",
  },
];

/** The section that owns the plain `/settings` address. */
export const DEFAULT_SETTINGS_SECTION = SETTINGS_SECTIONS[0]!.to;
