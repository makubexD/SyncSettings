/**
 * This machine's hold list (contract "mksync setting hold and mksync setting
 * unhold"): adding and removing one item, kept in the record's order.
 */

import { sortedHeld } from "./record.ts";
import type { HeldItem } from "./record.ts";

/** What `hold` did: added the item, found it held, or found its whole file
 * held. */
export interface HoldOutcome {
  readonly outcome: "added" | "already" | "covered";
  readonly held: readonly HeldItem[];
}

/** What `unhold` did: removed the item, or found it not held. */
export interface UnholdOutcome {
  readonly outcome: "removed" | "absent";
  readonly held: readonly HeldItem[];
}

function sameItem(left: HeldItem, right: HeldItem): boolean {
  return left.file === right.file && left.key === right.key;
}

/** Whether the list holds `item` itself, not only its whole file. */
export function holdsItem(held: readonly HeldItem[], item: HeldItem): boolean {
  return held.some((candidate) => sameItem(candidate, item));
}

/** Whether `file` is held as a whole. */
export function holdsWholeFile(
  held: readonly HeldItem[],
  file: string,
): boolean {
  return held.some((item) => item.file === file && item.key === undefined);
}

/** Add `item`. A key whose whole file is held is already covered; a whole
 * file keeps its key holds, which apply again after its unhold. */
export function addHeld(
  held: readonly HeldItem[],
  item: HeldItem,
): HoldOutcome {
  if (holdsItem(held, item)) {
    return { outcome: "already", held };
  }
  if (item.key !== undefined && holdsWholeFile(held, item.file)) {
    return { outcome: "covered", held };
  }
  return { outcome: "added", held: sortedHeld([...held, item]) };
}

/** Remove `item` itself; a key only its whole-file hold covers isn't held. */
export function removeHeld(
  held: readonly HeldItem[],
  item: HeldItem,
): UnholdOutcome {
  if (!holdsItem(held, item)) {
    return { outcome: "absent", held };
  }
  return {
    outcome: "removed",
    held: held.filter((candidate) => !sameItem(candidate, item)),
  };
}
