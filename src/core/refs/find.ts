/**
 * References: paths in a settings file that name another entry's file
 * (contract "Import check"). Pure: reads the config and the file's text,
 * never the disk.
 */
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import { parseJson } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";

/** A path start in a json string value, and the run of characters after it
 * up to the next whitespace or quote. */
const JSON_REF = /(?:<HOME>|~)\/[^\s"']+/g;
/** A whole line `@<name>` in an import entry. */
const IMPORT_LINE = /^@(\S+)$/;

/** The references in one entry's text, as `~/…`, in order and without
 * repeats. Only `json` and `import` entries are read. */
export function findRefs(
  entry: ConfigV2Entry,
  text: string,
): readonly string[] {
  if (entry.merge === "json") {
    return unique(jsonRefs(text));
  }
  if (entry.merge === "import") {
    return unique(importRefs(entry, text));
  }
  return [];
}

/** The references in a JSON text, as `~/…`, in order and without repeats:
 * what `findRefs` reads in a `json` entry. */
export function jsonTextRefs(text: string): readonly string[] {
  return unique(jsonRefs(text));
}

/** Every entry by each local path it has (`localPath` and every
 * `localPaths` value), in config order. */
export function entriesByLocalPath(
  config: ConfigV2,
): ReadonlyMap<string, readonly ConfigV2Entry[]> {
  const map = new Map<string, ConfigV2Entry[]>();
  for (const entry of config.entries) {
    const paths = new Set<string>();
    if (entry.localPath !== undefined) {
      paths.add(entry.localPath);
    }
    for (const path of Object.values(entry.localPaths ?? {})) {
      if (path !== undefined) {
        paths.add(path);
      }
    }
    for (const path of paths) {
      const list = map.get(path);
      if (list === undefined) {
        map.set(path, [entry]);
      } else {
        list.push(entry);
      }
    }
  }
  return map;
}

function jsonRefs(text: string): string[] {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    return [];
  }
  const refs: string[] = [];
  collectStrings(parsed.value, (value) => {
    for (const match of value.matchAll(JSON_REF)) {
      refs.push(match[0].replace(/^<HOME>\//, "~/"));
    }
  });
  return refs;
}

function collectStrings(value: JsonValue, visit: (text: string) => void): void {
  switch (value.kind) {
    case "string":
      visit(value.value);
      return;
    case "array":
      for (const item of value.items) {
        collectStrings(item, visit);
      }
      return;
    case "object":
      for (const item of value.entries.values()) {
        collectStrings(item, visit);
      }
      return;
    default:
      return;
  }
}

function importRefs(entry: ConfigV2Entry, text: string): string[] {
  const home = entry.localPath ?? Object.values(entry.localPaths ?? {})[0];
  if (home === undefined) {
    return [];
  }
  const slash = home.lastIndexOf("/");
  const folder = slash < 0 ? "" : home.slice(0, slash + 1);
  const refs: string[] = [];
  for (const raw of text.split("\n")) {
    const match = IMPORT_LINE.exec(raw.replace(/\r$/, "").trim());
    if (match !== null) {
      refs.push(`${folder}${match[1]}`);
    }
  }
  return refs;
}

function unique(refs: readonly string[]): readonly string[] {
  return [...new Set(refs)];
}
