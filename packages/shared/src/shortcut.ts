import z from "zod";

/**
 * The logical modifiers a Shortcut can hold.
 *
 * `mod` is the platform's primary modifier: Command on macOS, Control on
 * Windows and Linux. `ctrl` is a physical Control key that a macOS reader can
 * record on its own; on the other platforms Control is `mod`.
 */
export type ShortcutModifier = "alt" | "ctrl" | "mod" | "shift";

/** The two modifier families a saved Shortcut must work inside. */
export type ShortcutPlatform = "mac" | "other";

/**
 * One key combination: logical modifiers and the physical key under them.
 *
 * The key is an `event.code` token, not a character. A physical key keeps the
 * same token while the keyboard layout, the input method, or a dead key changes
 * the character that the combination would type.
 */
export type ShortcutBinding = {
  readonly key: string;
  /** The logical modifiers, in canonical order. */
  readonly modifiers: readonly ShortcutModifier[];
};

/** Every Shortcut this build manages. The order is the order settings shows. */
export const SHORTCUT_IDS = ["new-session", "open-settings"] as const;

export type ShortcutId = (typeof SHORTCUT_IDS)[number];

export type ShortcutDefinition = {
  readonly defaultBinding: ShortcutBinding;
};

/**
 * The built-in binding of every Shortcut, keyed by its id.
 *
 * `SHORTCUT_IDS` is the one list of ids: it gives the order, the type, and the
 * stored shape. A new Shortcut is one entry here.
 */
export const SHORTCUTS: Readonly<Record<ShortcutId, ShortcutDefinition>> = {
  "new-session": {
    defaultBinding: { key: "KeyN", modifiers: ["mod", "alt"] },
  },
  "open-settings": {
    defaultBinding: { key: "Comma", modifiers: ["mod", "alt"] },
  },
};

/**
 * Saved Shortcut customizations.
 *
 * A missing key follows the built-in default, `null` means the reader cleared
 * the Shortcut, and a binding is a custom override. Only differences are
 * stored, so a Shortcut added later inherits its default without a migration.
 */
export type ShortcutOverrides = Partial<
  Record<ShortcutId, ShortcutBinding | null>
>;

/** The value written when no Shortcut is customized. */
export const DEFAULT_SHORTCUT_OVERRIDES: ShortcutOverrides = {};

/** The keyboard fields that a Shortcut reads. A DOM `KeyboardEvent` has them all. */
export type ShortcutEvent = {
  readonly altKey: boolean;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly isComposing?: boolean;
  readonly metaKey: boolean;
  readonly repeat?: boolean;
  readonly shiftKey: boolean;
};

const PLATFORMS: readonly ShortcutPlatform[] = ["mac", "other"];

/** Canonical modifier order. Every stored and compared list uses it. */
const MODIFIER_ORDER: readonly ShortcutModifier[] = [
  "mod",
  "ctrl",
  "alt",
  "shift",
];

const MODIFIER_KEY_CODES: ReadonlySet<string> = new Set([
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "ShiftLeft",
  "ShiftRight",
]);

/** Punctuation that has a stable `event.code` on every layout this app supports. */
const PUNCTUATION_KEY_CODES: ReadonlySet<string> = new Set([
  "Backquote",
  "Backslash",
  "BracketLeft",
  "BracketRight",
  "Comma",
  "Equal",
  "Minus",
  "Period",
  "Quote",
  "Semicolon",
  "Slash",
  "Space",
]);

const LETTER_KEY_CODE = /^Key[A-Z]$/u;
const DIGIT_KEY_CODE = /^Digit[0-9]$/u;
const FUNCTION_KEY_CODE = /^F(?:[1-9]|1[0-2])$/u;

const KEY_LABELS: Readonly<Record<string, string>> = {
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
  Space: "Space",
};

const MODIFIER_LABELS: Readonly<
  Record<ShortcutPlatform, Readonly<Record<ShortcutModifier, string>>>
> = {
  mac: { alt: "⌥", ctrl: "⌃", mod: "⌘", shift: "⇧" },
  other: { alt: "Alt", ctrl: "Ctrl", mod: "Ctrl", shift: "Shift" },
};

/** The order modifiers are drawn in, per platform. */
const DISPLAY_ORDER: Readonly<
  Record<ShortcutPlatform, readonly ShortcutModifier[]>
> = {
  mac: ["ctrl", "alt", "shift", "mod"],
  other: ["mod", "ctrl", "alt", "shift"],
};

/** The text between the parts of one binding, per platform. */
const DISPLAY_SEPARATOR: Readonly<Record<ShortcutPlatform, string>> = {
  mac: "",
  other: "+",
};

/**
 * Combinations an editor, the browser, or a window manager owns.
 *
 * A managed Shortcut must not take one of them, or the reader loses copy,
 * paste, undo, reload, or the sidebar toggle.
 */
const RESERVED_BINDINGS: readonly ShortcutBinding[] = [
  { key: "KeyA", modifiers: ["mod"] },
  { key: "KeyB", modifiers: ["mod"] },
  { key: "KeyC", modifiers: ["mod"] },
  { key: "KeyH", modifiers: ["mod"] },
  { key: "KeyM", modifiers: ["mod"] },
  { key: "KeyQ", modifiers: ["mod"] },
  { key: "KeyR", modifiers: ["mod"] },
  { key: "KeyV", modifiers: ["mod"] },
  { key: "KeyW", modifiers: ["mod"] },
  { key: "KeyX", modifiers: ["mod"] },
  { key: "KeyZ", modifiers: ["mod"] },
  { key: "KeyZ", modifiers: ["mod", "shift"] },
];

const RESERVED_SIGNATURES: ReadonlySet<string> = new Set(
  RESERVED_BINDINGS.flatMap((binding) =>
    PLATFORMS.map((platform) => shortcutSignature(binding, platform))
  )
);

/** A reason a combination cannot become a Shortcut. */
export type ShortcutProblem =
  | "conflict"
  | "mod-and-ctrl"
  | "modifier-required"
  | "reserved"
  | "unsupported-key";

/** The shape of one keystroke while a reader records a Shortcut. */
export type ShortcutRecording =
  | { readonly status: "pending" }
  | { readonly binding: ShortcutBinding; readonly status: "recorded" }
  | {
      readonly conflictId?: ShortcutId;
      readonly problem: ShortcutProblem;
      readonly status: "rejected";
    };

/** Whether a key token can hold a Shortcut. Modifier keys only modify. */
export function isShortcutKeyCode(code: string): boolean {
  return (
    LETTER_KEY_CODE.test(code) ||
    DIGIT_KEY_CODE.test(code) ||
    FUNCTION_KEY_CODE.test(code) ||
    PUNCTUATION_KEY_CODES.has(code)
  );
}

/** Whether a key is a modifier, which a recording waits out instead of rejecting. */
export function isShortcutModifierKeyCode(code: string): boolean {
  return MODIFIER_KEY_CODES.has(code);
}

/** The label a binding shows for its key on the reader's platform. */
export function shortcutKeyLabel(key: string): string {
  const known = KEY_LABELS[key];
  if (known !== undefined) {
    return known;
  }
  if (LETTER_KEY_CODE.test(key)) {
    return key.slice("Key".length);
  }
  if (DIGIT_KEY_CODE.test(key)) {
    return key.slice("Digit".length);
  }
  return key;
}

/** Sort and de-duplicate a modifier list into its canonical form. */
export function canonicalModifiers(
  modifiers: readonly ShortcutModifier[]
): ShortcutModifier[] {
  return MODIFIER_ORDER.filter((modifier) => modifiers.includes(modifier));
}

/**
 * The physical modifiers a logical list means on one platform.
 *
 * macOS keeps Command and Control apart. Windows and Linux have one Control
 * key, so `mod` and `ctrl` both mean it there.
 */
function effectiveModifiers(
  modifiers: readonly ShortcutModifier[],
  platform: ShortcutPlatform
): ReadonlySet<string> {
  const effective = new Set<string>();
  for (const modifier of modifiers) {
    if (modifier === "mod") {
      effective.add(platform === "mac" ? "meta" : "ctrl");
    } else if (modifier === "ctrl") {
      effective.add("ctrl");
    } else {
      effective.add(modifier);
    }
  }
  return effective;
}

/** The logical modifiers an event pressed on one platform. */
function eventModifiers(
  event: ShortcutEvent,
  platform: ShortcutPlatform
): ShortcutModifier[] {
  const modifiers: ShortcutModifier[] = [];
  if (platform === "mac") {
    if (event.metaKey) {
      modifiers.push("mod");
    }
    if (event.ctrlKey) {
      modifiers.push("ctrl");
    }
  } else if (event.ctrlKey) {
    modifiers.push("mod");
  }
  if (event.altKey) {
    modifiers.push("alt");
  }
  if (event.shiftKey) {
    modifiers.push("shift");
  }
  return modifiers;
}

/**
 * One binding's identity on one platform.
 *
 * Two combinations with the same signature press the same keys, so the second
 * cannot be recorded without taking the first one away.
 */
function shortcutSignature(
  binding: ShortcutBinding,
  platform: ShortcutPlatform
): string {
  const modifiers = [...effectiveModifiers(binding.modifiers, platform)]
    .toSorted()
    .join("+");
  return `${binding.key}|${modifiers}`;
}

/** Whether two bindings want the same keys on any platform this app serves. */
export function shortcutsConflict(
  a: ShortcutBinding,
  b: ShortcutBinding
): boolean {
  return PLATFORMS.some(
    (platform) =>
      shortcutSignature(a, platform) === shortcutSignature(b, platform)
  );
}

/** Whether the combination belongs to the editor, the browser, or the window. */
export function isReservedShortcut(binding: ShortcutBinding): boolean {
  return PLATFORMS.some((platform) =>
    RESERVED_SIGNATURES.has(shortcutSignature(binding, platform))
  );
}

/**
 * The reason one combination cannot be a Shortcut, or `null` when it can.
 *
 * This is the one rule. The recorder, the server, and read normalization all
 * ask it instead of repeating a part of it.
 */
export function shortcutBindingProblem(
  binding: ShortcutBinding
): Exclude<ShortcutProblem, "conflict"> | null {
  if (!isShortcutKeyCode(binding.key)) {
    return "unsupported-key";
  }
  if (binding.modifiers.includes("mod") && binding.modifiers.includes("ctrl")) {
    return "mod-and-ctrl";
  }
  if (
    !binding.modifiers.some(
      (modifier) =>
        modifier === "mod" || modifier === "ctrl" || modifier === "alt"
    )
  ) {
    return "modifier-required";
  }
  if (isReservedShortcut(binding)) {
    return "reserved";
  }
  return null;
}

function definitionOf(id: ShortcutId): ShortcutDefinition {
  const definition = SHORTCUTS[id];
  if (definition === undefined) {
    throw new Error(`Unknown Shortcut: ${id}`);
  }
  return definition;
}

/**
 * The binding that actually acts for one Shortcut.
 *
 * A missing override follows the default; a `null` override clears it, so the
 * answer is `null` and nothing listens.
 */
export function resolveShortcut(
  id: ShortcutId,
  overrides: ShortcutOverrides
): ShortcutBinding | null {
  const override = overrides[id];
  return override === undefined ? definitionOf(id).defaultBinding : override;
}

/**
 * Drop one customization, so the Shortcut follows its built-in default again.
 *
 * The result holds only the other customizations, which is what the sparse map
 * promises: a missing key is not a default written down.
 */
export function resetShortcut(
  id: ShortcutId,
  overrides: ShortcutOverrides
): ShortcutOverrides {
  const next: ShortcutOverrides = {};
  for (const other of SHORTCUT_IDS) {
    const binding = overrides[other];
    if (other !== id && binding !== undefined) {
      next[other] = binding;
    }
  }
  return next;
}

/** Every binding that acts, in registry order. Cleared Shortcuts are left out. */
export function resolveShortcuts(
  overrides: ShortcutOverrides
): { readonly binding: ShortcutBinding; readonly id: ShortcutId }[] {
  const resolved: { binding: ShortcutBinding; id: ShortcutId }[] = [];
  for (const id of SHORTCUT_IDS) {
    const binding = resolveShortcut(id, overrides);
    if (binding !== null) {
      resolved.push({ binding, id });
    }
  }
  return resolved;
}

/** Whether two bindings press the same keys. */
function sameShortcutBinding(a: ShortcutBinding, b: ShortcutBinding): boolean {
  return (
    a.key === b.key &&
    a.modifiers.length === b.modifiers.length &&
    a.modifiers.every((modifier) => b.modifiers.includes(modifier))
  );
}

/** Two acting Shortcuts that want the same keys. */
export type ShortcutConflict = {
  readonly first: ShortcutId;
  readonly second: ShortcutId;
};

/** The first pair of acting Shortcuts that want the same keys, if any. */
export function findResolvedConflict(
  overrides: ShortcutOverrides
): ShortcutConflict | null {
  const resolved = resolveShortcuts(overrides);
  for (let index = 0; index < resolved.length; index += 1) {
    for (let other = index + 1; other < resolved.length; other += 1) {
      if (
        shortcutsConflict(resolved[index]!.binding, resolved[other]!.binding)
      ) {
        return { first: resolved[index]!.id, second: resolved[other]!.id };
      }
    }
  }
  return null;
}

/**
 * The Shortcut that gives up its binding.
 *
 * A customization loses against a default, because the default has no stored
 * entry to drop. Between two customizations, the later one loses.
 */
export function conflictLoser(
  conflict: ShortcutConflict,
  overrides: ShortcutOverrides
): ShortcutId {
  return Object.hasOwn(overrides, conflict.second)
    ? conflict.second
    : conflict.first;
}

/** The Shortcut on the other side of a conflict from `id`. */
export function conflictOther(
  conflict: ShortcutConflict,
  id: ShortcutId
): ShortcutId {
  return conflict.first === id ? conflict.second : conflict.first;
}

/**
 * The other Shortcut that already holds this combination, if any.
 *
 * `id` is the Shortcut being recorded, so its current binding does not count
 * against the new one.
 */
export function findShortcutConflict(
  id: ShortcutId,
  binding: ShortcutBinding,
  overrides: ShortcutOverrides
): ShortcutId | null {
  for (const other of SHORTCUT_IDS) {
    if (other === id) {
      continue;
    }
    const otherBinding = resolveShortcut(other, overrides);
    if (otherBinding !== null && shortcutsConflict(binding, otherBinding)) {
      return other;
    }
  }
  return null;
}

/**
 * The Shortcut one keystroke triggers, or `null` when it triggers none.
 *
 * Shortcuts stay live while the reader types in an editor or an input: only the
 * combination itself decides.
 */
export function shortcutIdForEvent(
  event: ShortcutEvent,
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform
): ShortcutId | null {
  if (event.repeat === true || event.isComposing === true) {
    return null;
  }
  if (!isShortcutKeyCode(event.code)) {
    return null;
  }
  const pressed = effectiveModifiers(eventModifiers(event, platform), platform);
  for (const id of SHORTCUT_IDS) {
    const binding = resolveShortcut(id, overrides);
    if (binding === null || binding.key !== event.code) {
      continue;
    }
    const wanted = effectiveModifiers(binding.modifiers, platform);
    if (
      wanted.size === pressed.size &&
      [...wanted].every((modifier) => pressed.has(modifier))
    ) {
      return id;
    }
  }
  return null;
}

/**
 * Read one keystroke as a new binding for a Shortcut.
 *
 * A modifier key alone is `pending`: the reader is still forming the
 * combination. Every refusal names its reason so the screen can say it.
 */
export function recordShortcut(
  event: ShortcutEvent,
  platform: ShortcutPlatform,
  context: { readonly id: ShortcutId; readonly overrides: ShortcutOverrides }
): ShortcutRecording {
  if (
    event.isComposing === true ||
    isShortcutModifierKeyCode(event.code) ||
    event.code === "Unknown"
  ) {
    return { status: "pending" };
  }
  if (!isShortcutKeyCode(event.code)) {
    return { problem: "unsupported-key", status: "rejected" };
  }

  const binding: ShortcutBinding = {
    key: event.code,
    modifiers: canonicalModifiers(eventModifiers(event, platform)),
  };
  const problem = shortcutBindingProblem(binding);
  if (problem !== null) {
    return { problem, status: "rejected" };
  }
  const conflictId = findShortcutConflict(
    context.id,
    binding,
    context.overrides
  );
  if (conflictId !== null) {
    return { conflictId, problem: "conflict", status: "rejected" };
  }
  return { binding, status: "recorded" };
}

/** The parts a badge draws, in the order the platform writes them. */
function formatShortcutParts(
  binding: ShortcutBinding,
  platform: ShortcutPlatform
): string[] {
  const labels = MODIFIER_LABELS[platform];
  const parts = DISPLAY_ORDER[platform]
    .filter((modifier) => binding.modifiers.includes(modifier))
    .map((modifier) => labels[modifier]);
  parts.push(shortcutKeyLabel(binding.key));
  return parts;
}

/** One binding as text, for a hint that is not drawn with badges. */
export function formatShortcut(
  binding: ShortcutBinding,
  platform: ShortcutPlatform
): string {
  return formatShortcutParts(binding, platform).join(
    DISPLAY_SEPARATOR[platform]
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseShortcutBinding(raw: unknown): ShortcutBinding | null {
  if (!isRecord(raw)) {
    return null;
  }
  const { key } = raw;
  const { modifiers } = raw;
  if (typeof key !== "string" || !Array.isArray(modifiers)) {
    return null;
  }
  if (
    !modifiers.every(
      (modifier): modifier is ShortcutModifier =>
        typeof modifier === "string" &&
        (MODIFIER_ORDER as readonly string[]).includes(modifier)
    )
  ) {
    return null;
  }
  const canonical = canonicalModifiers(modifiers);
  if (canonical.length === 0) {
    return null;
  }
  return { key, modifiers: canonical };
}

/**
 * Turn stored data into overrides this build can act on.
 *
 * Unknown Shortcut ids, malformed entries, and entries that would press the
 * keys of another Shortcut are dropped. A dropped customization follows the
 * default, so a bad record never breaks settings and never leaves two
 * Shortcuts on one key. A cleared Shortcut holds no keys, so another Shortcut
 * can take them. A default takes the keys from a customization. Between two
 * customizations, the earlier Shortcut in `SHORTCUT_IDS` keeps the keys.
 */
export function normalizeShortcutOverrides(input?: unknown): ShortcutOverrides {
  if (!isRecord(input)) {
    return {};
  }

  const valid: ShortcutOverrides = {};
  for (const id of SHORTCUT_IDS) {
    if (!Object.hasOwn(input, id)) {
      continue;
    }
    const raw = input[id];
    if (raw === null) {
      valid[id] = null;
      continue;
    }
    const binding = parseShortcutBinding(raw);
    if (binding === null || shortcutBindingProblem(binding) !== null) {
      continue;
    }
    // A binding that presses the default keys is not a customization. Dropping
    // it keeps the stored map sparse, and the screen then has nothing to reset.
    if (sameShortcutBinding(binding, definitionOf(id).defaultBinding)) {
      continue;
    }
    valid[id] = binding;
  }

  let kept: ShortcutOverrides = valid;
  let conflict = findResolvedConflict(kept);
  let remaining: number = SHORTCUT_IDS.length;
  while (conflict !== null) {
    if (remaining === 0) {
      throw new Error("Two built-in bindings press the same keys.");
    }
    kept = resetShortcut(conflictLoser(conflict, kept), kept);
    conflict = findResolvedConflict(kept);
    remaining -= 1;
  }
  return kept;
}

const PROBLEM_MESSAGES: Readonly<Record<ShortcutProblem, string>> = {
  conflict: "This key combination is used by another Shortcut.",
  "mod-and-ctrl": "A Shortcut cannot use Mod and Ctrl together.",
  "modifier-required": "A Shortcut needs Mod, Alt, or Ctrl.",
  reserved: "This key combination is reserved.",
  "unsupported-key": "This key cannot be used in a Shortcut.",
};

const shortcutModifierSchema = z.enum(["alt", "ctrl", "mod", "shift"]);

/**
 * The stored shape of one binding, checked against the one rule.
 *
 * The API takes this schema as its input, so a reserved or malformed
 * combination cannot reach the database through a hand-made request.
 */
export const shortcutBindingSchema = z
  .object({
    key: z.string(),
    modifiers: z.array(shortcutModifierSchema).readonly(),
  })
  .strict()
  .superRefine((binding, context) => {
    const problem = shortcutBindingProblem(binding);
    if (problem !== null) {
      context.addIssue({ code: "custom", message: PROBLEM_MESSAGES[problem] });
    }
  });

/** The stored shape of the overrides map, checked against the same rule. */
export const shortcutOverridesSchema = z
  .partialRecord(z.enum(SHORTCUT_IDS), shortcutBindingSchema.nullable())
  .superRefine((overrides, context) => {
    const conflict = findResolvedConflict(overrides);
    if (conflict !== null) {
      context.addIssue({
        code: "custom",
        message: PROBLEM_MESSAGES.conflict,
      });
    }
  });
