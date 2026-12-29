// Dev-only: a `whole` entry on a file type that has a finer merge (no-silent-loss phase 4, part 3).
import type { ConfigV2, ConfigV2Entry, MergeType } from "../src/core/config/types.ts";

const GITCONFIG_NAME = ".gitconfig";

interface FinerMerge {
  readonly kind: string;
  readonly merge: MergeType;
}

/** The merge that keeps each layer's keys apart for this file, if its type has one. */
function finerMerge(file: string): FinerMerge | undefined {
  const name = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
  if (name.endsWith(".json")) {
    return { kind: "JSON file", merge: "json" };
  }
  if (name === GITCONFIG_NAME || name.startsWith(`${GITCONFIG_NAME}.`)) {
    return { kind: "git config file", merge: "gitconfig" };
  }
  return undefined;
}

/** ` (windows)` for an entry limited to some systems, so same-file entries read apart. */
function osLabel(entry: ConfigV2Entry): string {
  return entry.os === undefined ? "" : ` (${entry.os.join(", ")})`;
}

function problemFor(entry: ConfigV2Entry): string | undefined {
  if (entry.merge !== "whole" || entry.keepWhole !== undefined) {
    return undefined;
  }
  const finer = finerMerge(entry.file);
  return finer === undefined
    ? undefined
    : `${entry.file}${osLabel(entry)}: merge whole on a ${finer.kind}; use merge ${finer.merge}, or add "keepWhole": "<why it stays whole>" to the entry`;
}

/** One line per `whole` entry whose file has a finer merge and no `keepWhole` reason. */
export function wholeMergeProblems(config: ConfigV2): string[] {
  return config.entries
    .map(problemFor)
    .filter((problem): problem is string => problem !== undefined);
}
