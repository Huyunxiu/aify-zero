import type { ComponentType } from "react";

import { RenderedSection } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import type { StepViewProps } from "./types";
import { defineStepView } from "./view";

/** Props received by a custom extension part view component. */
export type ExtensionPartViewProps = StepViewProps<"extension">;

const EXTENSION_PART_KEY_SEPARATOR = "\u0000";

const extensionPartViews = new Map<
  string,
  ComponentType<ExtensionPartViewProps>
>();

const extensionViewKey = (pluginId: string, kind: string): string =>
  `${pluginId}${EXTENSION_PART_KEY_SEPARATOR}${kind}`;

/**
 * Registers a custom Step View component for one `(pluginId, kind)` pair.
 * @param pluginId - Owning extension identifier.
 * @param kind - Extension part kind within the plugin.
 * @param component - React view component rendering the extension part.
 * @returns Cleanup function that unregisters the view.
 */
export function registerExtensionPartView(
  pluginId: string,
  kind: string,
  component: ComponentType<ExtensionPartViewProps>
): () => void {
  const key = extensionViewKey(pluginId, kind);
  extensionPartViews.set(key, component);

  return () => {
    if (extensionPartViews.get(key) === component) {
      extensionPartViews.delete(key);
    }
  };
}

/**
 * Looks up a registered Step View component for `(pluginId, kind)`.
 * @param pluginId - Owning extension identifier.
 * @param kind - Extension part kind within the plugin.
 * @returns Registered component, or `undefined` when absent.
 */
export function getExtensionPartView(
  pluginId: string,
  kind: string
): ComponentType<ExtensionPartViewProps> | undefined {
  return extensionPartViews.get(extensionViewKey(pluginId, kind));
}

/** The title a fallback row uses when no title came with the part. */
const extensionTitle = (part: StepViewProps<"extension">["part"]): string =>
  part.fallback?.title ?? `${part.pluginId} · ${part.kind}`;

/** Fallback Step View rendered when an extension is uninstalled or has no custom view. */
export const ExtensionFallbackStep = ({
  part,
  status,
  duration,
}: ExtensionPartViewProps) => {
  const title = extensionTitle(part);
  const text = part.fallback?.text;

  return (
    <StepShell
      body={
        <StepFrame
          duration={duration}
          status={status}
          summary={text}
          title={title}
        >
          <RenderedSection label={part.pluginId}>
            <div className="whitespace-pre-wrap break-words text-sm text-foreground">
              {text ?? part.kind}
            </div>
          </RenderedSection>
        </StepFrame>
      }
      duration={duration}
      icon={<StepIcon name="extension" />}
      label={<StepLabel action={title} />}
      status={status}
      summary={text}
    />
  );
};

/**
 * Dispatches an `AgentExtensionPart` to its registered view, hides silent parts,
 * and falls back cleanly for visible parts without a registered view.
 */
export const ExtensionStepView = defineStepView<"extension">(
  (props) => {
    const { part } = props;
    const CustomView = getExtensionPartView(part.pluginId, part.kind);
    if (CustomView) {
      return <CustomView {...props} />;
    }

    if (part.visibility === "silent") {
      return null;
    }

    return <ExtensionFallbackStep {...props} />;
  },
  {
    activeLabel: extensionTitle,
    isVisible: (part) =>
      part.visibility === "visible" ||
      getExtensionPartView(part.pluginId, part.kind) !== undefined,
  }
);
