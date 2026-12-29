import { getPalette, palettes } from "@oreo-design/avatar";
import type { PalettePreset, ShapeId } from "@oreo-design/avatar";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";

/** FNV-1a, 32-bit: one stable number per Bot id, on every machine. */
function hashOf(value: string): number {
  let hash = 0x81_1c_9d_c5;

  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  return Math.abs(hash);
}

/** The three shape families a Bot's face draws with, in hash order. */
const SHAPES: readonly ShapeId[] = ["flare", "nova", "jade"];

/**
 * The Default Bot is the face a new workspace sees first, so it names its shape and its
 * palette. The hash would give it `Moon Pearl`, which is almost the page colour.
 */
const DEFAULT_BOT_SHAPE: ShapeId = "flare";
const DEFAULT_BOT_PALETTE = "blueberry-milk";

/** The face that a Bot without an uploaded image draws. */
export interface BotFace {
  readonly shape: ShapeId;
  readonly palette: PalettePreset;
}

/** The face a Bot without an uploaded image draws, from `botId` alone. */
export function botFaceFor(botId: string): BotFace {
  if (botId === DEFAULT_BOT_ID) {
    return {
      palette: getPalette(DEFAULT_BOT_PALETTE),
      shape: DEFAULT_BOT_SHAPE,
    };
  }

  const hash = hashOf(botId);

  return {
    palette: palettes[hash % palettes.length] ?? palettes[0],
    shape: SHAPES[hash % SHAPES.length] ?? DEFAULT_BOT_SHAPE,
  };
}
