import { createAvatar, getPalette, palettes } from "@oreo-design/avatar";
import type { ShapeId } from "@oreo-design/avatar";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/ui/components/avatar";
import type { Mode } from "@workspace/ui/theme";
import { Facehash, stringHash } from "facehash";
import { useMemo } from "react";

import { assetUrl } from "../lib/asset-url";
import { DEFAULT_BOT_AVATAR_STYLE } from "../lib/bot-avatar-style";
import type { BotAvatarStyle } from "../lib/bot-avatar-style";
import { cn } from "../lib/utils";
import { useOptionalTheme } from "./theme-provider";

export type BotAvatarSize = "xs" | "sm" | "md" | "lg";

/** One Bot size per avatar size. */
const AVATAR_SIZE = { xs: "xs", sm: "sm", md: "default", lg: "lg" } as const;

/** The five chart roles, so a Facehash face follows every Palette and Mode. */
const FACEHASH_COLOR_CLASSES = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
];

/**
 * The eyes take the page colour. The chart steps sit mid-tone in both Modes, so this
 * ink reads against them in light, dark, and a custom palette without a new token.
 */
const FACEHASH_FACE_CLASS = "size-full text-background";

/**
 * Light Mode presets are pastel, and the palest of them (`Moon Pearl` is `#edf0ff`) is
 * paler than the page. The face steps this far down in lightness there, so the disc
 * reads against a light background. Dark Mode keeps the library's own anchors.
 */
const OREO_LIGHT_TONE = { lightness: -0.08 } as const;

/**
 * The Default Bot is the face a new workspace sees first, so it names its palette. The
 * hash would give it `Moon Pearl`, which is almost the page colour.
 */
const OREO_DEFAULT_BOT_PALETTE = "blueberry-milk";

/** The three shape families an Oreo face draws with, in hash order. */
const OREO_SHAPES: readonly ShapeId[] = ["flare", "nova", "jade"];

/** The shape family an Oreo face draws with, from `botId` alone. */
export function oreoShapeFor(botId: string): ShapeId {
  return OREO_SHAPES[stringHash(botId) % OREO_SHAPES.length] ?? "flare";
}

/** The preset palette an Oreo face draws with: named for the Default Bot, hashed else. */
export function oreoPaletteFor(botId: string) {
  if (botId === DEFAULT_BOT_ID) {
    return getPalette(OREO_DEFAULT_BOT_PALETTE);
  }

  return palettes[stringHash(botId) % palettes.length] ?? palettes[0];
}

/** A face with no name is a decoration: it says nothing to a screen reader. */
function nameProps(name: string | undefined): {
  "aria-hidden"?: true;
  "aria-label"?: string;
} {
  return name === undefined || name === ""
    ? { "aria-hidden": true }
    : { "aria-label": name };
}

/** One generated face per Bot; the seed is the `botId`, never the name. */
export interface GeneratedBotAvatarProps {
  readonly botId: string;
  readonly style: BotAvatarStyle;
  /** The resolved Mode. `Oreo` paints a separate light and dark token set. */
  readonly mode: Mode;
}

/**
 * The face a Bot shows when it has no uploaded image.
 *
 * Both styles are local SVG: no network request, and the same input always draws the
 * same face.
 */
export function GeneratedBotAvatar({
  botId,
  style,
  mode,
}: GeneratedBotAvatarProps) {
  if (style === "oreo") {
    return <OreoBotAvatar botId={botId} mode={mode} />;
  }

  return (
    <Facehash
      aria-hidden="true"
      className={FACEHASH_FACE_CLASS}
      colorClasses={FACEHASH_COLOR_CLASSES}
      enableBlink={false}
      intensity3d="subtle"
      interactive={false}
      name={botId}
      showInitial={false}
      size="100%"
      variant="solid"
    />
  );
}

/**
 * `Oreo` on the shape family and the preset palette that `botId` picks.
 *
 * The wrapper hides the drawing from a screen reader: the avatar's root states the Bot
 * name, and the SVG carries its own title.
 */
function OreoBotAvatar({
  botId,
  mode,
}: {
  readonly botId: string;
  readonly mode: Mode;
}) {
  const svg = useMemo(
    () =>
      createAvatar({
        appearance: mode,
        palette: oreoPaletteFor(botId),
        shape: oreoShapeFor(botId),
        tone: mode === "light" ? OREO_LIGHT_TONE : undefined,
        variantId: botId,
      }).svg,
    [botId, mode]
  );

  return (
    <span
      aria-hidden="true"
      className="block size-full [&>svg]:block [&>svg]:size-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export interface BotAvatarProps {
  readonly botId: string;
  /** The Bot's name, said by a screen reader. Without it the face is a decoration. */
  readonly name?: string;
  /** The file name under the Bot's asset directory; without it the generated face shows. */
  readonly avatarPath?: string | null;
  /** A value that changes when the Bot does, so a replaced image is fetched again. */
  readonly version?: number | string;
  readonly size?: BotAvatarSize;
  readonly className?: string;
}

/**
 * A Bot's face: the image it uploaded, else the face its `botId` generates.
 *
 * The root carries the Bot's name: the sidebar locates a row by it, and a screen reader
 * says which Bot this is. Without a name the face is a decoration.
 */
export function BotAvatar({
  botId,
  name,
  avatarPath,
  version,
  size = "sm",
  className,
}: BotAvatarProps) {
  const hasImage =
    avatarPath !== undefined && avatarPath !== null && avatarPath !== "";
  const theme = useOptionalTheme();

  return (
    <Avatar
      {...nameProps(name)}
      className={cn("shrink-0", className)}
      size={AVATAR_SIZE[size]}
    >
      {hasImage ? (
        <AvatarImage
          alt={name ?? ""}
          src={assetUrl({ kind: "bot", id: botId }, "avatar", version)}
        />
      ) : null}
      {/* The generated face fills the slot, so the fallback clips it to the circle. */}
      <AvatarFallback className="overflow-hidden rounded-full bg-transparent p-0">
        <GeneratedBotAvatar
          botId={botId}
          mode={theme?.resolvedTheme ?? "light"}
          style={theme?.botAvatarStyle ?? DEFAULT_BOT_AVATAR_STYLE}
        />
      </AvatarFallback>
    </Avatar>
  );
}
