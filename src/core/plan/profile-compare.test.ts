import { describe, expect, test } from "bun:test";
import type { Profile } from "../config/profile.ts";
import type { ConfigV2, Os } from "../config/types.ts";
import { profileCompare } from "./profile-compare.ts";
import type { CompareInput, ComparedProfile } from "./profile-compare.ts";

const CONFIG: ConfigV2 = {
  schemaVersion: 2,
  modules: { parity: { description: "Parity files" } },
  entries: [
    {
      file: "parity/settings.json",
      module: "parity",
      merge: "json",
      localPath: "~/.config/parity/settings.json",
      description: "Parity json",
    },
    {
      file: "parity/notes.txt",
      module: "parity",
      merge: "whole",
      localPath: "~/.config/parity/notes.txt",
      description: "Parity notes",
    },
  ],
};

const SETTINGS = "parity/settings.json";

function makeProfile(name: string, overrides: Partial<Profile> = {}): Profile {
  return {
    name,
    modules: ["parity"],
    values: {},
    destinations: {},
    reach: "profile",
    retired: false,
    ...overrides,
  };
}

function compared(
  name: string,
  oses: readonly Os[],
  values = {},
): ComparedProfile {
  return { profile: makeProfile(name, { values }), oses };
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function json(value: unknown): Uint8Array {
  return bytes(`${JSON.stringify(value)}\n`);
}

function makeInput(
  profiles: readonly ComparedProfile[],
  files: Readonly<Record<string, Uint8Array>>,
  overrides: Partial<CompareInput> = {},
): CompareInput {
  return {
    config: CONFIG,
    profiles,
    notCompared: [],
    files: new Map(Object.entries(files)),
    recordValues: {},
    visibility: "private",
    ...overrides,
  };
}

describe("profileCompare", () => {
  test("should suggest the base for a key every profile sets alike", () => {
    const lines = profileCompare(
      makeInput([compared("a", ["linux"]), compared("b", ["windows"])], {
        [`profiles/a/${SETTINGS}`]: json({ model: "opus" }),
        [`profiles/b/${SETTINGS}`]: json({ model: "opus" }),
      }),
    );

    expect(lines).toContain("Same in every profile (a, b):");
    expect(lines).toContain('  parity  settings.json  model: "opus"');
    expect(lines).toContain(
      "    mksync setting move parity/settings.json model --to base --dry-run",
    );
  });

  test("should suggest the OS layer for a key only the profiles of one OS share", () => {
    const lines = profileCompare(
      makeInput(
        [
          compared("a", ["linux"]),
          compared("b", ["windows"]),
          compared("c", ["windows"]),
        ],
        {
          [`profiles/b/${SETTINGS}`]: json({ theme: "dark" }),
          [`profiles/c/${SETTINGS}`]: json({ theme: "dark" }),
        },
      ),
    );

    expect(lines).toContain("Same in every Windows profile (b, c):");
    expect(lines).toContain(
      "    mksync setting move parity/settings.json theme --to os --dry-run",
    );
  });

  test("should suggest the layer that already gives a profile's setting", () => {
    const lines = profileCompare(
      makeInput([compared("b", ["windows"])], {
        [`dotfiles/common/${SETTINGS}`]: json({ fromBase: 1 }),
        [`dotfiles/windows/${SETTINGS}`]: json({ fromOs: 2 }),
        [`profiles/b/${SETTINGS}`]: json({ fromBase: 1, fromOs: 2 }),
      }),
    );

    expect(lines).toContain(
      "    mksync setting move parity/settings.json fromBase --to base --dry-run",
    );
    expect(lines).toContain(
      "    mksync setting move parity/settings.json fromOs --to os --dry-run",
    );
  });

  test("should count an array with an item the layers below lack as different", () => {
    const lines = profileCompare(
      makeInput([compared("b", ["windows"])], {
        [`dotfiles/common/${SETTINGS}`]: json({ list: ["x"], same: ["x"] }),
        [`profiles/b/${SETTINGS}`]: json({ list: ["x", "y"], same: ["x"] }),
      }),
    );

    expect(lines).toContain("  b  parity  settings.json  same[]: 1 item(s)");
    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should quote a key that holds more than letters, digits and ._-[]", () => {
    const lines = profileCompare(
      makeInput([compared("a", ["linux"]), compared("b", ["linux"])], {
        [`profiles/a/${SETTINGS}`]: json({ "a b": 1 }),
        [`profiles/b/${SETTINGS}`]: json({ "a b": 1 }),
      }),
    );

    expect(lines).toContain(
      "    mksync setting move parity/settings.json 'a b' --to base --dry-run",
    );
  });

  test("should suggest the base for a whole file every profile holds alike", () => {
    const lines = profileCompare(
      makeInput([compared("a", ["linux"]), compared("b", ["linux"])], {
        "profiles/a/parity/notes.txt": bytes("notes\n"),
        "profiles/b/parity/notes.txt": bytes("notes\n"),
      }),
    );

    expect(lines).toContain("  parity  notes.txt  (whole file)");
    expect(lines).toContain(
      "    mksync setting move parity/notes.txt --to base --dry-run",
    );
  });

  test("should print a profile's value with its values hidden", () => {
    const lines = profileCompare(
      makeInput(
        [compared("b", ["windows"], { "<YOUR_EMAIL>": "jane@example.com" })],
        {
          [`dotfiles/common/${SETTINGS}`]: json({ mail: "jane@example.com" }),
          [`profiles/b/${SETTINGS}`]: json({ mail: "jane@example.com" }),
        },
      ),
    );

    expect(lines).toContain('  b  parity  settings.json  mail: "<YOUR_EMAIL>"');
  });

  test("should print only the first line and the public line when nothing is compared", () => {
    const lines = profileCompare(
      makeInput([], {}, { notCompared: ["old"], visibility: "public" }),
    );

    expect(lines).toEqual([
      "Profiles compared: none",
      "Not compared (no machine record here): old",
      "",
      "Other profiles: unknown while the repo is public.",
    ]);
  });

  test("should leave out the every-profile section with one profile", () => {
    const lines = profileCompare(
      makeInput([compared("b", ["windows"])], {
        [`profiles/b/${SETTINGS}`]: json({ own: 1 }),
      }),
    );

    expect(lines).toEqual([
      "Profiles compared: b (windows)",
      "",
      "Same as the layers below:",
      "  (none)",
      "",
      "Different per profile: 1 setting(s), kept as they are.",
    ]);
  });

  test("should not suggest a key the OS layer removes, as the merge reads it", () => {
    const lines = profileCompare(
      makeInput([compared("p", ["linux"])], {
        [`dotfiles/common/${SETTINGS}`]: json({ a: 1 }),
        [`dotfiles/linux/${SETTINGS}`]: json({
          "mksync:remove": [{ key: ["a"] }],
        }),
        [`profiles/p/${SETTINGS}`]: json({ a: 1 }),
      }),
    );

    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should not suggest a nested key the OS layer replaces", () => {
    const lines = profileCompare(
      makeInput([compared("p", ["linux"])], {
        [`dotfiles/common/${SETTINGS}`]: json({ a: { b: 1 } }),
        [`dotfiles/linux/${SETTINGS}`]: json({ a: 5 }),
        [`profiles/p/${SETTINGS}`]: json({ a: { b: 1 } }),
      }),
    );

    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should not suggest an empty array nothing below gives", () => {
    const lines = profileCompare(
      makeInput([compared("p", ["linux"])], {
        [`profiles/p/${SETTINGS}`]: json({ a: [] }),
      }),
    );

    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should not suggest an OS move a profile on two OSes would lose elsewhere", () => {
    const lines = profileCompare(
      makeInput(
        [
          compared("p", ["linux", "windows"]),
          compared("q", ["windows"]),
          compared("r", ["linux"]),
        ],
        {
          [`profiles/p/${SETTINGS}`]: json({ x: 1 }),
          [`profiles/q/${SETTINGS}`]: json({ x: 1 }),
          [`profiles/r/${SETTINGS}`]: json({ x: 2 }),
        },
      ),
    );

    expect(lines.join("\n")).not.toContain("--to os");
    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should hide a value that belongs to a profile other than the first", () => {
    const lines = profileCompare(
      makeInput(
        [
          compared("a", ["linux"]),
          compared("w", ["windows"], { "<WORK_EMAIL>": "a@corp.example" }),
        ],
        {
          [`profiles/a/${SETTINGS}`]: json({ email: "a@corp.example" }),
          [`profiles/w/${SETTINGS}`]: json({ email: "a@corp.example" }),
        },
      ),
    );

    expect(lines).toContain('  parity  settings.json  email: "<WORK_EMAIL>"');
  });

  test("should count a key with a single quote instead of suggesting it", () => {
    const lines = profileCompare(
      makeInput([compared("a", ["linux"]), compared("b", ["linux"])], {
        [`profiles/a/${SETTINGS}`]: json({ "it's": 1 }),
        [`profiles/b/${SETTINGS}`]: json({ "it's": 1 }),
      }),
    );

    expect(lines.join("\n")).not.toContain("it's");
    expect(lines).toContain(
      "Different per profile: 1 setting(s), kept as they are.",
    );
  });

  test("should leave a dir entry out, as setting move can't name its files", () => {
    const config: ConfigV2 = {
      ...CONFIG,
      entries: [
        {
          file: "parity/d",
          module: "parity",
          merge: "dir",
          localPath: "~/.config/parity/d",
          description: "Parity folder",
        },
      ],
    };
    const lines = profileCompare(
      makeInput(
        [compared("a", ["linux"]), compared("b", ["linux"])],
        {
          "profiles/a/parity/d/x.conf": bytes("same\n"),
          "profiles/b/parity/d/x.conf": bytes("same\n"),
        },
        { config },
      ),
    );

    expect(lines).toContain(
      "Different per profile: 0 setting(s), kept as they are.",
    );
  });
});
