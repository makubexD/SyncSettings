/**
 * The reference check (contract "New settings", A setting sent wider than its
 * file): a write bound for the base, an OS layer or the profile that names a
 * file some machine of that group doesn't get stops the push. Pure.
 */
import { escapeControl } from "../answer.ts";
import type { Os } from "../config/types.ts";
import { effectiveOs, selectEntries } from "../layers/select.ts";
import type { LayerName } from "../layers/select.ts";
import { findRefs } from "../refs/find.ts";
import { changeLineNumbers } from "./groups.ts";
import { layerWords } from "./newsettings.ts";
import { layerWrites } from "./profilevalues.ts";
import {
  fileReach,
  fits,
  fittingLayers,
  groupMachines,
  machinesWords,
} from "./refreach.ts";
import type { Machines, SettingHome } from "./refreach.ts";
import type { ChangeLine, NewSettingLine, RunPlan, Snapshot } from "./types.ts";

const DECODER = new TextDecoder();

/** One file a write sends wider than the machines that get it: the change
 * the block numbers it under (0 when the block prints none), the path, who
 * gets the file and the widest group that does. */
export interface ReferenceHit {
  readonly change: number;
  readonly ref: string;
  readonly machines: Machines;
  readonly widest: LayerName;
}

/**
 * Every file a write of `plan` newly names, in a layer some machine of whose
 * group doesn't get it, in change order. A path the layer's file already
 * named before the run, and a path no entry names (decision D4), are left
 * alone. `lines` are the block's change lines and `settings` its new
 * settings, numbered after them.
 */
export function referenceHits(
  plan: RunPlan,
  snapshot: Snapshot,
  lines: readonly ChangeLine[],
  settings: readonly NewSettingLine[] = [],
): readonly ReferenceHit[] {
  const profile = snapshot.record?.profile ?? snapshot.profile?.name;
  const numbers = changeLineNumbers(lines, snapshot.record, snapshot.os);
  const hits = new Map<string, ReferenceHit>();
  for (const write of layerWrites(plan, snapshot, selectEntries)) {
    if (write.layer === "machine") {
      continue;
    }
    if (write.layer === "profile" && profile === undefined) {
      continue;
    }
    const before = snapshot.repoFiles.get(write.repoPath);
    const had = new Set(
      before === undefined ? [] : findRefs(write.entry, DECODER.decode(before)),
    );
    const home: SettingHome = {
      oses: effectiveOs(snapshot.config, write.entry),
      module: write.entry.module,
    };
    const group = groupMachines(
      snapshot.config,
      home,
      write.layer,
      snapshot.os,
      profile ?? "",
    );
    for (const ref of findRefs(write.entry, write.texts[0] ?? "")) {
      const reach = fileReach(snapshot.config, ref);
      if (had.has(ref) || reach.machines === undefined || fits(group, reach)) {
        continue;
      }
      const widest =
        fittingLayers(
          snapshot.config,
          home,
          [reach],
          snapshot.os,
          profile ?? "",
        )[0] ?? "machine";
      const change = changeOf(
        { lines, numbers, settings },
        write.layer,
        write.module,
        write.file,
        ref,
      );
      hits.set(`${change} ${ref}`, {
        change,
        ref,
        machines: reach.machines,
        widest,
      });
    }
  }
  return [...hits.values()].sort((left, right) => left.change - right.change);
}

interface Numbering {
  readonly lines: readonly ChangeLine[];
  readonly numbers: readonly number[];
  readonly settings: readonly NewSettingLine[];
}

/** The number of the change that brings `ref`: a change line of the write's
 * layer and file that shows it, else a new setting of that file that names
 * it, else the file's first change line; 0 when there is none. */
function changeOf(
  numbering: Numbering,
  layer: LayerName,
  module: string,
  file: string,
  ref: string,
): number {
  const { lines, numbers, settings } = numbering;
  const forms = [ref, ref.replace(/^~\//, "<HOME>/")];
  let first: number | undefined;
  for (const [index, line] of lines.entries()) {
    const number = numbers[index] ?? 0;
    if (
      number === 0 ||
      line.layer !== layer ||
      line.module !== module ||
      line.file !== file
    ) {
      continue;
    }
    if (forms.some((form) => line.what.includes(form))) {
      return number;
    }
    first ??= number;
  }
  const highest = Math.max(0, ...numbers);
  const setting = settings.findIndex(
    (item) =>
      item.module === module &&
      item.file === file &&
      (item.refs ?? []).includes(ref),
  );
  if (setting >= 0) {
    return highest + setting + 1;
  }
  return first ?? 0;
}

/** The line each hit prints (contract "New settings", A setting sent wider
 * than its file). */
export function referenceRefusedLines(
  hits: readonly ReferenceHit[],
  os: Os,
  profile: string,
): readonly string[] {
  return hits.map((hit) => {
    const where =
      hit.widest === "machine"
        ? "keep it on this machine"
        : `send it to ${layerWords(hit.widest, os, profile)} or narrower`;
    return `ERROR: change ${hit.change} names ${escapeControl(hit.ref)}, which only ${machinesWords(hit.machines)} gets; ${where}.`;
  });
}
