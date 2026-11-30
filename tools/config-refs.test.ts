import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import type { ConfigV2, ConfigV2Entry } from "../src/core/config/types.ts";
import { parseV2 } from "../src/core/config/v2.ts";
import { sharedRefErrors } from "./config-refs.ts";

const SETTINGS: ConfigV2Entry = {
  file: "tool/settings.json",
  module: "tool",
  merge: "json",
  localPath: "~/.tool/settings.json",
};
const GUARD: ConfigV2Entry = {
  file: "tool/guard.sh",
  module: "tool",
  merge: "whole",
  localPath: "~/.tool/guard.sh",
};
const HOOK = '{"hook": "<HOME>/.tool/guard.sh"}\n';

function config(
  guard: ConfigV2Entry,
  guardProfiles?: readonly string[],
): ConfigV2 {
  return {
    schemaVersion: 2,
    modules: {
      tool: { description: "Tool" },
      worker: {
        description: "Worker",
        ...(guardProfiles !== undefined ? { profiles: guardProfiles } : {}),
      },
    },
    entries: [SETTINGS, guard],
  };
}

function files(map: Readonly<Record<string, string>>) {
  return (path: string): string | undefined => map[path];
}

describe("sharedRefErrors", () => {
  test("should refuse the base layer naming a file of a module with profiles", () => {
    const errors = sharedRefErrors(
      config({ ...GUARD, module: "worker" }, ["personal"]),
      files({ "dotfiles/common/tool/settings.json": HOOK }),
    );
    expect(errors).toEqual([
      "ERROR dotfiles/common/tool/settings.json: ~/.tool/guard.sh is in module worker, which not every machine the base layer reaches has.",
    ]);
  });

  test("should refuse the Linux layer naming a Windows-only entry's file", () => {
    const errors = sharedRefErrors(
      config({ ...GUARD, os: ["windows"] }),
      files({ "dotfiles/linux/tool/settings.json": HOOK }),
    );
    expect(errors).toEqual([
      "ERROR dotfiles/linux/tool/settings.json: ~/.tool/guard.sh is in module tool, which not every machine the linux layer reaches has.",
    ]);
  });

  test("should accept a same-OS file of a module with no profiles", () => {
    const errors = sharedRefErrors(
      config({ ...GUARD, os: ["linux"] }),
      files({ "dotfiles/linux/tool/settings.json": HOOK }),
    );
    expect(errors).toEqual([]);
  });

  test("should refuse the base layer naming a file only some of its systems get", () => {
    const errors = sharedRefErrors(
      config({ ...GUARD, os: ["linux"] }),
      files({ "dotfiles/common/tool/settings.json": HOOK }),
    );
    expect(errors).toHaveLength(1);
  });

  test("should accept the repo's own config", () => {
    const parsed = parseV2(readFileSync("sync-config.json", "utf8"));
    if (!parsed.ok) {
      throw new Error(parsed.error.message);
    }
    const read = (path: string): string | undefined =>
      existsSync(path) ? readFileSync(path, "utf8") : undefined;
    expect(sharedRefErrors(parsed.value, read)).toEqual([]);
  });
});
