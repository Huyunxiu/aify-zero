import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import {
  normalizeShortcutOverrides,
  recordShortcut,
  resetShortcut,
  resolveShortcut,
  shortcutIdForEvent,
} from "@workspace/shared/shortcut";
import type {
  ShortcutBinding,
  ShortcutId,
  ShortcutOverrides,
  ShortcutPlatform,
  ShortcutProblem,
} from "@workspace/shared/shortcut";
import { toastManager } from "@workspace/ui/components/toast";
import { requestComposerFocus } from "@workspace/ui/lib/composer-focus";
import {
  hasBlockingModal,
  isInsideTerminal,
} from "@workspace/ui/lib/modal-layer";
import { client } from "@workspace/ui/lib/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { detectShortcutPlatform } from "./platform";

/** One refused keystroke, shown under the Shortcut it was recorded for. */
export type ShortcutRefusal = {
  readonly conflictId?: ShortcutId;
  readonly id: ShortcutId;
  readonly problem: ShortcutProblem;
};

type ShortcutContextValue = {
  /** The binding that acts for one Shortcut; `null` when the reader cleared it. */
  readonly bindingOf: (id: ShortcutId) => ShortcutBinding | null;
  readonly cancelRecording: () => void;
  readonly clear: (id: ShortcutId) => void;
  /** Whether any Shortcut differs from its built-in default. */
  readonly hasCustomizations: boolean;
  /** Start a new Session under the Default Bot, with no attached project. */
  readonly newSession: () => void;
  /** Open settings. It stays open when it is already open. */
  readonly openSettings: () => void;
  readonly isCustomized: (id: ShortcutId) => boolean;
  readonly platform: ShortcutPlatform;
  readonly recording: ShortcutRefusal | null;
  readonly recordingId: ShortcutId | null;
  readonly reset: (id: ShortcutId) => void;
  readonly resetAll: () => void;
  readonly startRecording: (id: ShortcutId) => void;
};

const ShortcutContext = React.createContext<ShortcutContextValue | undefined>(
  undefined
);

/** Read the Shortcut state. */
export function useShortcut(): ShortcutContextValue {
  const value = React.useContext(ShortcutContext);

  if (value === undefined) {
    throw new Error("useShortcut must be used inside a ShortcutProvider");
  }

  return value;
}

/**
 * Owns Shortcuts for the whole signed-in interface.
 *
 * The saved overrides come from user settings, so a changed binding reaches
 * every device that uses this server. Listening starts only here, in the shared
 * renderer: the desktop shell has no second implementation to keep in step.
 */
export function ShortcutProvider({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [platform] = React.useState(detectShortcutPlatform);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  const overrides = React.useMemo(
    () => normalizeShortcutOverrides(settingsQuery.data?.shortcuts),
    [settingsQuery.data?.shortcuts]
  );

  const [recordingId, setRecordingId] = React.useState<ShortcutId | null>(null);
  const [recording, setRecording] = React.useState<ShortcutRefusal | null>(
    null
  );

  const saveMutation = useMutation({
    mutationFn: async (next: ShortcutOverrides) =>
      await client.setting.update({ shortcuts: next }),
    onError: (error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        title: t("requestFailed"),
        type: "error",
      });
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(["settings"], saved);
    },
  });
  const { mutate: save } = saveMutation;

  const bindingOf = React.useCallback(
    (id: ShortcutId) => resolveShortcut(id, overrides),
    [overrides]
  );

  const isCustomized = React.useCallback(
    (id: ShortcutId) => Object.hasOwn(overrides, id),
    [overrides]
  );

  const clear = React.useCallback(
    (id: ShortcutId) => {
      save({ ...overrides, [id]: null });
    },
    [overrides, save]
  );

  const reset = React.useCallback(
    (id: ShortcutId) => {
      save(resetShortcut(id, overrides));
    },
    [overrides, save]
  );

  const resetAll = React.useCallback(() => {
    save({});
  }, [save]);

  const startRecording = React.useCallback((id: ShortcutId) => {
    setRecording(null);
    setRecordingId(id);
  }, []);

  const cancelRecording = React.useCallback(() => {
    setRecording(null);
    setRecordingId(null);
  }, []);

  // A recorder belongs to the Settings Section that started it. Leaving the
  // section, or closing Settings, stops it, so it cannot hold the keys unseen.
  React.useEffect(() => {
    if (recordingId !== null && !pathname.startsWith("/settings")) {
      cancelRecording();
    }
  }, [cancelRecording, pathname, recordingId]);

  const openNewSession = React.useCallback(() => {
    requestComposerFocus();
    void navigate({
      params: { sessionId: generateSessionId() },
      search: { botId: DEFAULT_BOT_ID },
      to: "/sessions/$sessionId",
    });
  }, [navigate]);

  const openSettings = React.useCallback(() => {
    // Already open: pressing the Shortcut again must not close settings.
    if (pathname === "/settings" || pathname.startsWith("/settings/")) {
      return;
    }
    void navigate({ to: "/settings" });
  }, [navigate, pathname]);

  // The Shortcuts that act. A modal dialog or an active recorder pauses them.
  React.useEffect(() => {
    if (recordingId !== null) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasBlockingModal()) {
        return;
      }
      // The terminal owns its Control combinations. Command combinations stay
      // global, because no shell uses them.
      if (platform === "other" && isInsideTerminal(event.target)) {
        return;
      }
      const id = shortcutIdForEvent(event, overrides, platform);
      if (id === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (id === "new-session") {
        openNewSession();
      } else {
        openSettings();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openNewSession, openSettings, overrides, platform, recordingId]);

  // The recorder owns the keyboard while it is open.
  React.useEffect(() => {
    if (recordingId === null) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      // Keep the key away from the editor, the terminal, and the Settings
      // dialog: Escape must cancel the recording, not close Settings.
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        cancelRecording();
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        setRecording(null);
        setRecordingId(null);
        save({ ...overrides, [recordingId]: null });
        return;
      }

      const result = recordShortcut(event, platform, {
        id: recordingId,
        overrides,
      });
      if (result.status === "pending") {
        return;
      }
      if (result.status === "rejected") {
        setRecording({
          conflictId: result.conflictId,
          id: recordingId,
          problem: result.problem,
        });
        return;
      }
      setRecording(null);
      setRecordingId(null);
      save({ ...overrides, [recordingId]: result.binding });
    };

    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [cancelRecording, overrides, platform, recordingId, save]);

  const value = React.useMemo<ShortcutContextValue>(
    () => ({
      bindingOf,
      cancelRecording,
      clear,
      hasCustomizations: Object.keys(overrides).length > 0,
      isCustomized,
      newSession: openNewSession,
      openSettings,
      platform,
      recording,
      recordingId,
      reset,
      resetAll,
      startRecording,
    }),
    [
      bindingOf,
      cancelRecording,
      clear,
      isCustomized,
      openNewSession,
      openSettings,
      overrides,
      platform,
      recording,
      recordingId,
      reset,
      resetAll,
      startRecording,
    ]
  );

  return (
    <ShortcutContext.Provider value={value}>
      {children}
    </ShortcutContext.Provider>
  );
}
