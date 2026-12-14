import { defaultReach } from "../config/profile.ts";
import { describe, expect, test } from "bun:test";
import type { Profile } from "../config/profile.ts";
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import type { MachineRecord } from "../machine/record.ts";
import { refWarnings } from "./refs.ts";
import type { Snapshot } from "./types.ts";

const ENCODER = new TextEncoder();

const SETTINGS: ConfigV2Entry = {
  file: "tool/settings.json",
  module: "tool",
  merge: "json",
  localPath: "~/.tool/settings.json",
};
const GUARD: ConfigV2Entry = {
  file: "worker/guard.sh",
  module: "worker",
  merge: "whole",
  localPath: "~/.tool/guard.sh",
};
const CONFIG: ConfigV2 = {
  schemaVersion: 2,
  modules: {
    tool: { description: "Tool" },
    worker: { description: "Worker", profiles: ["personal"] },
  },
  entries: [SETTINGS, GUARD],
};
const HOOK = '{"hook": "<HOME>/.tool/guard.sh"}\n';
const BASE_SETTINGS = "dotfiles/common/tool/settings.json";

function record(
  profile: string,
  remove: readonly string[] = [],
): MachineRecord {
  return {
    name: "wk1-laptop",
    profile,
    os: "linux",
    hostname: "wk1-laptop",
    domain: null,
    claude: "claude",
    pullOnly: false,
    modules: { add: [], remove },
    values: {},
    replaced: [],
    retired: false,
  };
}

function profile(name: string, modules: readonly string[]): Profile {
  return { name, modules, values: {}, destinations: {}, reach: defaultReach(name), retired: false };
}

function makeSnapshot(
  overrides: Partial<Snapshot>,
  files: Readonly<Record<string, string>>,
): Snapshot {
  return {
    config: CONFIG,
    os: "linux",
    home: "/home/user",
    cwd: "/home/user",
    repoFiles: new Map(
      Object.entries(files).map(([path, text]) => [path, ENCODER.encode(text)]),
    ),
    localFiles: new Map(),
    localDirs: new Set(),
    values: {},
    env: {},
    only: [],
    ...overrides,
  };
}

function onProfile(
  name: string,
  files: Readonly<Record<string, string>>,
): Snapshot {
  return makeSnapshot(
    { record: record(name), profile: profile(name, ["tool", "worker"]) },
    files,
  );
}

describe("refWarnings", () => {
  test("should warn when the named file's module is off for the profile", () => {
    const warnings = refWarnings(
      onProfile("work-1", { [BASE_SETTINGS]: HOOK }),
    );
    expect(warnings).toEqual([
      `  WARN ${BASE_SETTINGS}: ~/.tool/guard.sh isn't on this machine (worker off, profile personal only).`,
    ]);
  });

  test("should not warn when the named file is on this machine", () => {
    expect(
      refWarnings(onProfile("personal", { [BASE_SETTINGS]: HOOK })),
    ).toEqual([]);
  });

  test("should give the entry os when no module rule turns it off", () => {
    const config: ConfigV2 = {
      ...CONFIG,
      modules: {
        tool: { description: "Tool" },
        worker: { description: "Worker" },
      },
      entries: [SETTINGS, { ...GUARD, os: ["windows"] }],
    };
    const warnings = refWarnings(
      makeSnapshot({ config }, { [BASE_SETTINGS]: HOOK }),
    );
    expect(warnings).toEqual([
      `  WARN ${BASE_SETTINGS}: ~/.tool/guard.sh isn't on this machine (worker/guard.sh is windows only).`,
    ]);
  });

  test("should warn about an @ line in an import entry whose module the record removes", () => {
    const main: ConfigV2Entry = {
      file: "tool/MAIN.md",
      module: "tool",
      merge: "import",
      localPath: "~/.tool/MAIN.md",
      importName: "MAIN.{layer}.md",
    };
    const extra: ConfigV2Entry = {
      file: "tool/EXTRA.md",
      module: "extra",
      merge: "whole",
      localPath: "~/.tool/EXTRA.md",
    };
    const config: ConfigV2 = {
      schemaVersion: 2,
      modules: {
        tool: { description: "Tool" },
        extra: { description: "Extra" },
      },
      entries: [main, extra],
    };
    const snapshot = makeSnapshot(
      {
        config,
        record: record("work-1", ["extra"]),
        profile: profile("work-1", ["tool", "extra"]),
      },
      { "dotfiles/common/tool/MAIN.md": "@EXTRA.md\n\n# Main\n" },
    );
    expect(refWarnings(snapshot)).toEqual([
      "  WARN dotfiles/common/tool/MAIN.md: ~/.tool/EXTRA.md isn't on this machine (extra off on this machine).",
    ]);
  });

  test("should not warn about a path no entry names", () => {
    const files = { [BASE_SETTINGS]: '{"hook": "<HOME>/.tool/other.sh"}\n' };
    expect(refWarnings(onProfile("work-1", files))).toEqual([]);
  });

  test("should name the latest layer that holds the reference", () => {
    const files = {
      [BASE_SETTINGS]: '{"a": 1}\n',
      "dotfiles/linux/tool/settings.json": HOOK,
      "profiles/work-1/tool/settings.json": '{"a": 2}\n',
    };
    expect(refWarnings(onProfile("work-1", files))).toEqual([
      "  WARN dotfiles/linux/tool/settings.json: ~/.tool/guard.sh isn't on this machine (worker off, profile personal only).",
    ]);
  });

  test("should not warn when a later layer replaces the key that held it", () => {
    const files = {
      [BASE_SETTINGS]: HOOK,
      "profiles/work-1/tool/settings.json": '{"hook": "true"}\n',
    };
    expect(refWarnings(onProfile("work-1", files))).toEqual([]);
  });
});
