/**
 * Contract "mksync setup", Answers and `--value`: the checks a flag and a
 * typed answer share (friendly phase 1, decision 6). Each returns a short
 * reason, or `undefined` when the text passes; the parser and the wizard each
 * put the reason in their own words, so neither keeps a copy of the rule.
 */
import { holdsControlCharacter } from "../core/answer.ts";
import { LAYER_NAME, RESERVED_LAYER_NAMES } from "../core/layers/names.ts";
import type { ClaudeMode } from "../core/machine/record.ts";
import type { ValuePlace } from "../core/machine/values.ts";
import { holdsPlaceholder } from "../core/values/hydrate.ts";
import type { ExistingAction, SetupMode } from "../wizard/setup.ts";

/** `--claude` and question 2, in the usage line's order. */
export const CLAUDE_CHOICES = [
  "none",
  "claude",
  "claude-deepseek",
] as const satisfies readonly ClaudeMode[];

/** `--mode` and question 3. */
export const MODE_CHOICES = [
  "push",
  "pull-only",
] as const satisfies readonly SetupMode[];

/** `--existing` and question 4. */
export const EXISTING_CHOICES = [
  "backup",
  "keep",
  "stop",
] as const satisfies readonly ExistingAction[];

/** `--linked-folder`: a linked folder's answer 1, 2 or 3, by position. */
export const LINKED_FOLDER_CHOICES = ["profile", "machine", "no"] as const;

export type LinkedFolderChoice = (typeof LINKED_FOLDER_CHOICES)[number];

/** `--value-layer`: a "kept on" answer 1 or 2, by position. */
export const VALUE_LAYER_CHOICES = [
  "profile",
  "machine",
] as const satisfies readonly ValuePlace[];

/** Why a value is refused, as `That value <reason>` and `--value` say it. */
export type ValueReason =
  "holds placeholder text" | "holds a control character";

/** Why a profile or machine name is refused. */
export type NameReason = "uses a-z, 0-9 and - only" | "is a reserved name";

/** Why a "kept on" answer is refused. */
export type PlaceReason = "is not 1 or 2";

/**
 * A value: no placeholder text (a pasted `<HOME>` is no value) and no control
 * character (a value is one line). Placeholder text is checked first, as the
 * parser always has. Emptiness is the caller's: an empty typed answer takes
 * the guess, an empty `--value` is refused.
 */
export function checkValue(value: string): ValueReason | undefined {
  if (holdsPlaceholder(value)) {
    return "holds placeholder text";
  }
  if (holdsControlCharacter(value)) {
    return "holds a control character";
  }
  return undefined;
}

/** A layer's name: a-z, 0-9 and `-`, and none of the reserved names. */
function checkLayerName(value: string): NameReason | undefined {
  if (!LAYER_NAME.test(value)) {
    return "uses a-z, 0-9 and - only";
  }
  return RESERVED_LAYER_NAMES.includes(value)
    ? "is a reserved name"
    : undefined;
}

/** A profile's name, typed or given with `--profile`. */
export function checkProfileName(value: string): NameReason | undefined {
  return checkLayerName(value);
}

/** A machine's name, given with `--name` or taken from the hostname. */
export function checkMachineName(value: string): NameReason | undefined {
  return checkLayerName(value);
}

/** A trimmed "kept on" answer: `1`, `2`, or empty (which takes `1`). */
export function checkPlace(answer: string): PlaceReason | undefined {
  return answer === "" || answer === "1" || answer === "2"
    ? undefined
    : "is not 1 or 2";
}
