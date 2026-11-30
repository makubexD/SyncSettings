import { describe, expect, test } from "bun:test";
import type { Scan } from "../adapters/scan.ts";
import {
  CLAUDE_CHOICES,
  checkProfileName,
  EXISTING_CHOICES,
  MODE_CHOICES,
} from "../cli/setup-checks.ts";
import { isValidLabel } from "../core/config/profile.ts";
import type { ConfigV2 } from "../core/config/types.ts";
import type { SetupFlags, SetupInput } from "./setup.ts";
import { firstRows, isYes } from "./setup-steps.ts";
import type { FirstAnswers, SetupContext } from "./setup-steps.ts";

const CONFIG: ConfigV2 = { schemaVersion: 2, modules: {}, entries: [] };

const SCAN: Scan = {
  os: "linux",
  hostname: "wk1-laptop",
  domain: null,
  gitEmail: null,
  tools: { found: ["git"], missing: [] },
  files: { existing: 0, total: 2 },
};

function context(
  overrides: Partial<SetupInput> = {},
  flags: SetupFlags = {},
): SetupContext {
  return {
    input: {
      scan: SCAN,
      config: CONFIG,
      profiles: [],
      records: [],
      isPrivate: false,
      today: "2026-11-29",
      flags,
      differ: { updates: 0, changes: 0, replaced: [], hasSyncPoint: false },
      bootstrapOffered: true,
      ...overrides,
    },
    names: ["personal"],
    name: "wk1-laptop",
  };
}

/** A new profile, so every first row is in the table. */
const NEW_PROFILE: FirstAnswers = { profile: "work-1", bootstrap: false };

function ids(ctx: SetupContext, state: FirstAnswers): readonly string[] {
  return firstRows(ctx, state).map((row) => row.id);
}

describe("firstRows", () => {
  test("should list every first row in order when a new profile is chosen", () => {
    expect(ids(context(), NEW_PROFILE)).toEqual([
      "profile",
      "label",
      "claude",
      "mode",
      "existing",
      "bootstrap",
    ]);
  });

  test("should give every row a non-empty hint", () => {
    for (const row of firstRows(context(), NEW_PROFILE)) {
      expect(row.hint.trim()).not.toBe("");
      expect(row.question(NEW_PROFILE).hint).toBe(row.hint);
    }
  });

  test("should use the command's own checks as each row's validator", () => {
    const rows = new Map(
      firstRows(context(), NEW_PROFILE).map((row) => [row.id, row.validator]),
    );
    expect(rows.get("profile")).toBe(checkProfileName);
    expect(rows.get("label")).toBe(isValidLabel);
    expect(rows.get("claude")).toBe(CLAUDE_CHOICES);
    expect(rows.get("mode")).toBe(MODE_CHOICES);
    expect(rows.get("existing")).toBe(EXISTING_CHOICES);
    expect(rows.get("bootstrap")).toBe(isYes);
  });

  test("should drop the bootstrap row when answer 4 is stop", () => {
    expect(ids(context(), { ...NEW_PROFILE, action: "stop" })).not.toContain(
      "bootstrap",
    );
  });

  test("should drop the bootstrap row when it isn't offered", () => {
    expect(
      ids(context({ bootstrapOffered: false }), NEW_PROFILE),
    ).not.toContain("bootstrap");
  });

  test("should drop the profile row when --profile decides it", () => {
    expect(ids(context({}, { profile: "work-1" }), NEW_PROFILE)).not.toContain(
      "profile",
    );
  });

  test("should drop the label row when the profile is personal", () => {
    expect(
      ids(context(), { profile: "personal", bootstrap: false }),
    ).not.toContain("label");
  });
});
