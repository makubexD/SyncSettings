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
import type { LinkedFolder } from "../adapters/store.ts";
import { runSteps } from "./engine.ts";
import type { Prompter, Reply } from "./engine.ts";
import type { SetupValues } from "./setup.ts";
import { firstRows, isYes, NO_ANSWERS, setupSteps } from "./setup-steps.ts";
import type { FlowAnswers, SetupContext } from "./setup-steps.ts";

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
const NEW_PROFILE: FlowAnswers = { ...NO_ANSWERS, profile: "work-1" };

function ids(ctx: SetupContext, state: FlowAnswers): readonly string[] {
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
      ids(context(), { ...NO_ANSWERS, profile: "personal" }),
    ).not.toContain("label");
  });
});

const FOLDER: LinkedFolder = {
  file: "bashrc",
  path: "~/tools",
  name: "tools",
  module: "shell",
  count: 2,
  bytes: 10,
  suggestion: "profile",
};

const VALUES: SetupValues = {
  places: ["<OTHER>"],
  questions: [
    {
      kind: "fill",
      placeholder: "<EMAIL>",
      text: "  Email (~/.gitconfig): ",
    },
  ],
};

/** Answers 1 to 4 from flags, so the table goes on to folders and values. */
const FIRST_FLAGS: SetupFlags = {
  profile: "personal",
  claude: "none",
  mode: "push",
  existing: "keep",
};

const ANSWERED: FlowAnswers = { ...NO_ANSWERS, profile: "personal" };

function laterContext(extra: SetupFlags = {}): SetupContext {
  const flags = { ...FIRST_FLAGS, ...extra };
  return {
    ...context({ bootstrapOffered: false }, flags),
    folders: () => [FOLDER],
    ...(flags.linkedFolder === undefined
      ? {}
      : {
          linkedFlags: new Map(
            flags.linkedFolder.map((flag) => [flag.path, flag.choice]),
          ),
        }),
    valueQuestions: () => Promise.resolve(VALUES),
  };
}

/** Answers by question title, then end of input; keeps the asked titles and
 * every line written. */
function byTitle(answers: Readonly<Record<string, string>>): {
  readonly prompter: Prompter;
  readonly asked: string[];
  readonly log: string[];
} {
  const asked: string[] = [];
  const log: string[] = [];
  return {
    asked,
    log,
    prompter: {
      ask: (question): Promise<Reply> => {
        asked.push(question.title);
        const text = Object.hasOwn(answers, question.title)
          ? answers[question.title]
          : undefined;
        return Promise.resolve(
          text === undefined ? { kind: "end" } : { kind: "answer", text },
        );
      },
      retry: (line) => {
        log.push(`retry ${line}`);
      },
      endGroup: (group) => {
        log.push(`end ${group}`);
      },
      note: (line) => {
        log.push(`note ${line}`);
      },
    },
  };
}

describe("setupSteps", () => {
  test("should not ask a folder when --linked-folder answers it", async () => {
    const { prompter, asked } = byTitle({
      "where <OTHER> lives": "1",
      "<EMAIL>": "a@b.c",
    });
    const result = await runSteps(
      setupSteps(
        laterContext({
          linkedFolder: [{ path: "~/tools", choice: "machine" }],
        }),
      ),
      ANSWERED,
      prompter,
    );
    expect(asked).not.toContain("folder ~/tools");
    expect(result).toMatchObject({
      kind: "done",
      state: { linked: { "~/tools": 2 } },
    });
  });

  test("should ask the kept-on rows before the value rows", async () => {
    const { prompter, asked } = byTitle({
      "folder ~/tools": "3",
      "where <OTHER> lives": "2",
      "<EMAIL>": "a@b.c",
    });
    const result = await runSteps(
      setupSteps(laterContext()),
      ANSWERED,
      prompter,
    );
    expect(asked).toEqual(["folder ~/tools", "where <OTHER> lives", "<EMAIL>"]);
    expect(result).toMatchObject({
      kind: "done",
      state: {
        places: { "<OTHER>": "machine" },
        values: [{ placeholder: "<EMAIL>", value: "a@b.c", source: "typed" }],
      },
    });
  });

  test("should stop with missing value after the group ends when input ends at a value", async () => {
    const { prompter, log } = byTitle({
      "folder ~/tools": "1",
      "where <OTHER> lives": "1",
    });
    const result = await runSteps(
      setupSteps(laterContext()),
      ANSWERED,
      prompter,
    );
    expect(result).toEqual({
      kind: "stop",
      stop: {
        ok: false,
        message: "ERROR: missing value for <EMAIL>",
        code: 1,
      },
    });
    expect(log.at(-1)).toBe("end values");
  });
});
