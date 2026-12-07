import { formatShortcut, SHORTCUT_IDS } from "@workspace/shared/shortcut";
import type { ShortcutId, ShortcutProblem } from "@workspace/shared/shortcut";
import { Button } from "@workspace/ui/components/button";
import { Kbd } from "@workspace/ui/components/kbd";
import { XIcon } from "lucide-react";
import { Fragment } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useShortcut } from "../shortcuts/shortcut-context";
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

/** What each Shortcut does, as the screen names it. */
const ACTION_KEYS = {
  "new-session": "settings.shortcuts.actions.newSession",
  "open-settings": "settings.shortcuts.actions.openSettings",
} as const satisfies Record<ShortcutId, string>;

/** Why the recorder refused the last combination. */
const PROBLEM_KEYS = {
  conflict: "settings.shortcuts.problem.conflict",
  "mod-and-ctrl": "settings.shortcuts.problem.modAndCtrl",
  "modifier-required": "settings.shortcuts.problem.modifierRequired",
  reserved: "settings.shortcuts.problem.reserved",
  "unsupported-key": "settings.shortcuts.problem.unsupportedKey",
} as const satisfies Record<ShortcutProblem, string>;

function ShortcutRow({ id }: { readonly id: ShortcutId }) {
  const { t } = useTranslation();
  const {
    bindingOf,
    clear,
    isCustomized,
    platform,
    refusal,
    recordingId,
    reset,
    startRecording,
  } = useShortcut();

  const binding = bindingOf(id);
  const isRecording = recordingId === id;
  const problem = refusal?.id === id ? refusal : null;
  const customized = isCustomized(id);

  let problemText: string | null = null;
  if (problem !== null) {
    if (problem.problem === "conflict" && problem.conflictId !== undefined) {
      problemText = t(
        problem.action === "reset"
          ? "settings.shortcuts.problem.resetConflict"
          : PROBLEM_KEYS.conflict,
        { shortcut: t(ACTION_KEYS[problem.conflictId]) }
      );
    } else {
      problemText = t(PROBLEM_KEYS[problem.problem]);
    }
  }

  let control: ReactNode;
  if (isRecording) {
    control = t("settings.shortcuts.recording");
  } else if (binding === null) {
    control = t("settings.shortcuts.notSet");
  } else {
    control = (
      <Kbd className="bg-transparent shadow-none">
        {formatShortcut(binding, platform)}
      </Kbd>
    );
  }

  return (
    <SettingItem variant="muted">
      <SettingItemContent>
        <SettingItemTitle>{t(ACTION_KEYS[id])}</SettingItemTitle>
        {problemText === null ? null : (
          <p className="text-destructive text-xs leading-normal">
            {problemText}
          </p>
        )}
      </SettingItemContent>
      <SettingItemActions>
        {customized ? (
          <Button
            onClick={() => {
              reset(id);
            }}
            size="sm"
            variant="ghost"
          >
            {t("settings.shortcuts.reset")}
          </Button>
        ) : null}
        {binding === null ? null : (
          <Button
            aria-label={t("settings.shortcuts.clear")}
            onClick={() => {
              clear(id);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
        )}
        <Button
          aria-label={t(
            isRecording
              ? "settings.shortcuts.recording"
              : "settings.shortcuts.record"
          )}
          className={
            isRecording
              ? "min-w-28 justify-center border-ring ring-3 ring-ring/50"
              : "min-w-28 justify-center"
          }
          onClick={() => {
            startRecording(id);
          }}
          size="sm"
          variant="outline"
        >
          {control}
        </Button>
      </SettingItemActions>
    </SettingItem>
  );
}

/**
 * Every managed Shortcut, with the keys that act now.
 *
 * A Shortcut is recorded, cleared, or reset here. The sidebar hints read the
 * same state, so a change shows up in the buttons a keyboard reader looks at.
 */
export function ShortcutsSettings() {
  const { t } = useTranslation();
  const { hasCustomizations, resetAll } = useShortcut();

  return (
    <div className="mx-auto flex w-2xl flex-col">
      <SettingGroupHeader className="flex-row items-center justify-between">
        <SettingGroupTitle>{t("settings.shortcuts.title")}</SettingGroupTitle>
        {hasCustomizations ? (
          <Button
            className="mr-1"
            onClick={() => {
              resetAll();
            }}
            size="sm"
            variant="ghost"
          >
            {t("settings.shortcuts.resetAll")}
          </Button>
        ) : null}
      </SettingGroupHeader>
      <SettingGroup>
        {SHORTCUT_IDS.map((id, index) => (
          <Fragment key={id}>
            {index === 0 ? null : <SettingSeparator />}
            <ShortcutRow id={id} />
          </Fragment>
        ))}
      </SettingGroup>
    </div>
  );
}
