import type { Profile, Reach } from "../config/profile.ts";
import { NONE, showLine } from "./show.ts";

/** A list joined with `, `, or `none` when it is empty. */
function listOrNone(items: readonly string[]): string {
  return items.length === 0 ? NONE : items.join(", ");
}

/** The layer's count, then its files after a colon when there are any. */
function layerLine(layerFiles: readonly string[]): string {
  const count = `${layerFiles.length} file(s)`;
  return layerFiles.length === 0 ? count : `${count}: ${layerFiles.join(", ")}`;
}

/** The reach line's words: the value, then what it means for this profile
 * (contract "Profile reach"). */
function reachWords(reach: Reach, profile: string): string {
  switch (reach) {
    case "all":
      return "all (changes go to all machines by default)";
    case "profile":
      return `profile (changes to shared settings stay in profile ${profile} unless you move them)`;
    default: {
      const unknown: never = reach;
      throw new Error(`unknown reach: ${String(unknown)}`);
    }
  }
}

/**
 * `mksync profile show`'s lines, per the contract's "mksync profile show":
 * the name, the label when there is one, the reach, the profile's own modules, its value
 * keys in code-unit order (never a value) and the layer's entry files, which
 * `layerFiles` holds already in config order. A retired profile adds
 * `retired   yes` last.
 */
export function renderProfileShow(
  profile: Profile,
  layerFiles: readonly string[],
): readonly string[] {
  const lines = [showLine("profile", profile.name)];
  if (profile.label !== undefined) {
    lines.push(showLine("label", profile.label));
  }
  lines.push(showLine("reach", reachWords(profile.reach, profile.name)));
  // Default sort compares UTF-16 code units: `<B>` comes before `<a>`.
  const keys = Object.keys(profile.values).sort();
  lines.push(
    showLine("modules", listOrNone(profile.modules)),
    showLine("values", listOrNone(keys)),
    showLine("layer", layerLine(layerFiles)),
  );
  if (profile.retired) {
    lines.push(showLine("retired", "yes"));
  }
  return lines;
}
