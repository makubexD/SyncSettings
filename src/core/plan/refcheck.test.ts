import { describe, expect, test } from "bun:test";
import type { Profile } from "../config/profile.ts";
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import { changeLines } from "./changes.ts";
import { referenceHits, referenceRefusedLines } from "./refcheck.ts";
import type { Action, RunPlan, Snapshot } from "./types.ts";

const HOME = "/home/user";
const PROFILE_NAME = "work-1";
const HOOK = "~/.config/parity/hook.sh";
const BASE_JSON = "dotfiles/common/parity/settings.json";
const OS_JSON = "dotfiles/linux/parity/settings.json";
const PROFILE_JSON = `profiles/${PROFILE_NAME}/parity/settings.json`;
const OLD_JSON = '{"hook":"none"}';
const HOOK_JSON = `{"hook":"${HOOK}"}`;

const JSON_ENTRY: ConfigV2Entry = {
  file: "parity/settings.json",
  module: "parity",
  merge: "json",
  localPath: "~/.config/parity/settings.json",
};

const LINUX_HOOK: ConfigV2Entry = {
  file: "parity/hook.sh",
  module: "parity",
  merge: "whole",
  localPath: HOOK,
  os: ["linux"],
};

const PROFILE: Profile = {
  name: PROFILE_NAME,
  modules: ["parity"],
  values: {},
  destinations: {},
  reach: "profile",
  retired: false,
};

function configOf(entries: readonly ConfigV2Entry[]): ConfigV2 {
  return {
    schemaVersion: 2,
    modules: { parity: { description: "Parity" } },
    entries,
  };
}

function snapshotOf(
  repo: Readonly<Record<string, string>>,
  entries: readonly ConfigV2Entry[] = [JSON_ENTRY, LINUX_HOOK],
): Snapshot {
  const repoFiles = new Map<string, Uint8Array>();
  for (const [path, text] of Object.entries(repo)) {
    repoFiles.set(path, new TextEncoder().encode(text));
  }
  return {
    config: configOf(entries),
    os: "linux",
    profile: PROFILE,
    home: HOME,
    cwd: HOME,
    repoFiles,
    localFiles: new Map(),
    localDirs: new Set(),
    values: {},
    env: {},
    only: [],
  };
}

function planOf(action: Action): RunPlan {
  return {
    steps: [
      {
        label: "step",
        line: 0,
        counted: true,
        actions: [{ action, failure: "failed" }],
      },
    ],
    finish: [],
    lines: [],
    summary: { kind: "none" },
    code: 0,
  };
}

function hitsFor(
  repo: Readonly<Record<string, string>>,
  path: string,
  text: string,
  entries?: readonly ConfigV2Entry[],
): ReturnType<typeof referenceHits> {
  const plan = planOf({
    kind: "writeRepo",
    path,
    bytes: new TextEncoder().encode(text),
  });
  const snapshot = snapshotOf(repo, entries);
  return referenceHits(plan, snapshot, changeLines(plan, snapshot));
}

describe("referenceHits", () => {
  test("should stop a base write that newly names a linux-only file", () => {
    // Act
    const hits = hitsFor({ [BASE_JSON]: OLD_JSON }, BASE_JSON, HOOK_JSON);

    // Assert
    expect(hits).toEqual([
      {
        change: 1,
        ref: HOOK,
        machines: { oses: ["linux"] },
        widest: "os",
      },
    ]);
  });

  test("should let the OS layer name a file only its machines get", () => {
    // Act
    const hits = hitsFor({ [OS_JSON]: OLD_JSON }, OS_JSON, HOOK_JSON);

    // Assert
    expect(hits).toEqual([]);
  });

  test("should stop a profile write when the profile reaches other OSes", () => {
    // Act
    const hits = hitsFor({ [PROFILE_JSON]: OLD_JSON }, PROFILE_JSON, HOOK_JSON);

    // Assert
    expect(hits.map((hit) => hit.widest)).toEqual(["os"]);
  });

  test("should leave a path the layer already named before the run", () => {
    // Act
    const hits = hitsFor(
      { [BASE_JSON]: HOOK_JSON },
      BASE_JSON,
      `{"hook":"${HOOK}","other":1}`,
    );

    // Assert
    expect(hits).toEqual([]);
  });

  test("should leave a path no entry names", () => {
    // Act
    const hits = hitsFor({ [BASE_JSON]: OLD_JSON }, BASE_JSON, HOOK_JSON, [
      JSON_ENTRY,
    ]);

    // Assert
    expect(hits).toEqual([]);
  });

  test("should find the path in its <HOME> form", () => {
    // Act
    const hits = hitsFor(
      { [BASE_JSON]: OLD_JSON },
      BASE_JSON,
      '{"hook":"<HOME>/.config/parity/hook.sh"}',
    );

    // Assert
    expect(hits.map((hit) => hit.ref)).toEqual([HOOK]);
  });
});

describe("referenceRefusedLines", () => {
  test("should name the change, the file's machines and the widest group", () => {
    // Act
    const lines = referenceRefusedLines(
      [{ change: 4, ref: HOOK, machines: { oses: ["linux"] }, widest: "os" }],
      "linux",
      PROFILE_NAME,
    );

    // Assert
    expect(lines).toEqual([
      `ERROR: change 4 names ${HOOK}, which only Linux machines gets; send it to Linux machines or narrower.`,
    ]);
  });

  test("should say to keep it on this machine when no shared group fits", () => {
    // Act
    const lines = referenceRefusedLines(
      [
        {
          change: 2,
          ref: HOOK,
          machines: { oses: ["linux"], profiles: ["personal"] },
          widest: "machine",
        },
      ],
      "windows",
      PROFILE_NAME,
    );

    // Assert
    expect(lines).toEqual([
      `ERROR: change 2 names ${HOOK}, which only profile personal on Linux machines gets; keep it on this machine.`,
    ]);
  });
});
