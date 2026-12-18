/**
 * `mksync machine list` and `mksync profile list` (contract "mksync machine
 * list", "mksync profile list"): the live names, one per line.
 */

/** A record or profile as the list reads it. */
export interface Listed {
  readonly name: string;
  readonly retired: boolean;
}

/** Where the store was read, and the line that says what it can't know. */
export interface ListPlace {
  readonly home: "state" | "repo";
  /** Printed on stderr when the store is the state folder, which knows only
   * this machine's side. */
  readonly unknownLine: string;
}

/** The lines a list prints: names on stdout, the unknown line on stderr. */
export interface ListLines {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

/** The live names in code-unit order; the state folder adds its unknown line. */
export function renderList(
  items: readonly Listed[],
  place: ListPlace,
): ListLines {
  const names = items
    .filter((item) => !item.retired)
    .map((item) => item.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return {
    stdout: names,
    stderr: place.home === "state" ? [place.unknownLine] : [],
  };
}
