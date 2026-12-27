import {
  PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
  PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
  PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
} from "@workspace/shared/plugin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { useTranslation } from "react-i18next";

export interface PluginAiConsentDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly modelName: string | null;
  readonly maxCallsPerMinute?: number;
  readonly maxCallsPerScope?: number;
  readonly maxOutputTokens?: number;
  readonly onAllow: () => void;
  readonly onDeny: () => void;
}

/**
 * Trusted host confirmation dialog shown the first time a Plugin View or
 * Artifact requests host-proxied `ui/ai-complete` model calls.
 */
export function PluginAiConsentDialog({
  open,
  title,
  modelName,
  maxCallsPerMinute = PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
  maxCallsPerScope = PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
  maxOutputTokens = PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
  onAllow,
  onDeny,
}: PluginAiConsentDialogProps) {
  const { t } = useTranslation();

  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onDeny();
        }
      }}
      open={open}
    >
      <AlertDialogContent data-part="plugin-ai-consent-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("pluginCanvas.aiConsentTitle", "Allow AI completions?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "pluginCanvas.aiConsentBody",
              '"{{title}}" wants to call {{model}} for pure-text completions (no tools or file access). Limits: {{perMin}}/min, {{maxCalls}} total in this session, {{maxTokens}} max output tokens. You can revoke access at any time.',
              {
                title,
                model:
                  modelName ??
                  t("pluginCanvas.sessionModel", "the session model"),
                perMin: maxCallsPerMinute,
                maxCalls: maxCallsPerScope,
                maxTokens: maxOutputTokens,
              }
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onDeny}>
            {t("common.cancel", "Cancel")}
          </AlertDialogCancel>
          <AlertDialogAction onClick={onAllow}>
            {t("pluginCanvas.aiConsentAllow", "Allow AI")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
