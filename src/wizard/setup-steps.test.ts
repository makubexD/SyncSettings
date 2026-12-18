import { describe, expect, test } from "bun:test";
import type { Scan } from "../adapters/scan.ts";
import { parseArgs } from "../cli/parse.ts";
import {
  CLAUDE_CHOICES,
  checkProfileName,
  checkValue,
  EXISTING_CHOICES,
  LINKED_FOLDER_CHOICES,
  MODE_CHOICES,
} from "../cli/setup-checks.ts";
import type { Profile } from "../core/config/profile.ts";
import type { MachineRecord } from "../core/machine/record.ts";
import { isValidLabel } from "../core/config/profile.ts";
import type { ConfigV2 } from "../core/config/types.ts";
import { runSetup } from "./setup.ts";
import type {
  SetupFlags,
  SetupInput,
  SetupIo,
  SetupOutcome,
  SetupValueQuestion,
} from "./setup.ts";
import type { LinkedFolder } from "../adapters/store.ts";
import { runSteps } from "./engine.ts";
import type { Prompter, Reply } from "./engine.ts";
import type { SetupValues } from "./setup.ts";
import {
  BOOTSTRAP_QUESTION,
  firstRows,
  isYes,
  NO_ANSWERS,
  Q1,
  Q2,
  Q3,
  Q4,
  setupSteps,
} from "./setup-steps.ts";
import type { FlowAnswers, SetupContext } from "./setup-steps.ts";

const CONFIG: ConfigV2 = { schemaVersion: 2, modules: {}, entries: [] };

/** The start of the reach question, asked for a profile the run creates. */
const REACH_QUESTION =
  " Should changes made on this machine go to all your machines by default? ";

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
      "reach",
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

  test("should list the suggested new profile as a last choice that answers its name when the guess is new", () => {
    const guessed: SetupContext = {
      ...context(),
      guess: { name: "work1", reason: "the git email.", takenByYes: false },
    };
    const question = firstRows(guessed, NO_ANSWERS)[0]?.question(NO_ANSWERS);
    expect(question?.choices).toEqual([
      { label: "personal" },
      { label: "new: work1", answer: "work1", hint: "Enter starts this new group" },
    ]);
    expect(question?.suggestion).toBe("work1");
  });

  test("should list only the profiles when the suggestion is a listed one", () => {
    const guessed: SetupContext = {
      ...context(),
      guess: { name: "personal", reason: "the git email.", takenByYes: false },
    };
    const question = firstRows(guessed, NO_ANSWERS)[0]?.question(NO_ANSWERS);
    expect(question?.choices).toEqual([{ label: "personal" }]);
    expect(question?.suggestion).toBe("1");
  });

  test("should title each first question in plain words", () => {
    expect(
      firstRows(context(), NEW_PROFILE).map(
        (row) => row.question(NEW_PROFILE).title,
      ),
    ).toEqual([
      "profile",
      "label",
      "sharing",
      "Claude",
      "sending changes back",
      "your files",
      "apps",
    ]);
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

  test("should drop the reach row when the profile already exists", () => {
    const existing = context({
      profiles: [
        {
          name: "work-1",
          modules: [],
          values: {},
          destinations: {},
          reach: "profile",
          retired: false,
        },
      ],
    });
    expect(ids(existing, NEW_PROFILE)).not.toContain("reach");
  });

  test("should drop the reach row when --reach or --yes decides it", () => {
    expect(ids(context({}, { reach: "all" }), NEW_PROFILE)).not.toContain(
      "reach",
    );
    expect(ids(context({}, { yes: true }), NEW_PROFILE)).not.toContain("reach");
  });

  test("should keep the reach row for a new personal profile", () => {
    expect(ids(context(), { ...NO_ANSWERS, profile: "personal" })).toContain(
      "reach",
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
  reach: "all",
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

  test("should title a value row by its rule's prompt when a sanitize rule names it", async () => {
    const named: SetupContext = {
      ...laterContext(),
      input: {
        ...laterContext().input,
        config: {
          ...CONFIG,
          entries: [
            {
              file: "git/gitconfig",
              module: "git",
              merge: "whole",
              localPath: "~/.gitconfig",
              sanitize: [{ placeholder: "<EMAIL>", prompt: "Email" }],
            },
          ],
        },
      },
    };
    const { prompter, asked } = byTitle({
      "folder ~/tools": "3",
      "where <OTHER> lives": "2",
      Email: "a@b.c",
    });
    await runSteps(setupSteps(named), ANSWERED, prompter);
    expect(asked).toContain("Email");
    expect(asked).not.toContain("<EMAIL>");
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

// Parity: answers typed into setup give a `Same as:` line whose flags, run
// with `--yes`, produce the same record and profile.

const WK1_RECORD: MachineRecord = {
  name: "wk1-laptop",
  profile: "work-1",
  os: "linux",
  hostname: "wk1-laptop",
  domain: null,
  claude: "claude",
  pullOnly: false,
  modules: { add: [], remove: [] },
  values: {},
  replaced: [],
  retired: false,
};

function storedProfile(name: string): Profile {
  return {
    name,
    modules: ["shell", "git"],
    values: {},
    destinations: {},
    reach: "profile",
    retired: false,
  };
}

const SCRIPTS: LinkedFolder = {
  file: ".bashrc",
  path: "~/scripts",
  name: "scripts",
  module: "shell",
  count: 1,
  bytes: 40,
  suggestion: "profile",
};

const RULES: ConfigV2 = {
  ...CONFIG,
  modules: { shell: { description: "Shell" }, git: { description: "Git" } },
  entries: [
    {
      file: "git/gitconfig",
      module: "git",
      merge: "whole",
      localPath: "~/.gitconfig",
      sanitize: [
        { placeholder: "<OTHER>", prompt: "Other value" },
        { placeholder: "<YOUR_NAME>", prompt: "Full name" },
      ],
    },
  ],
};

const NAME_ASKED: SetupValueQuestion = {
  kind: "fill",
  placeholder: "<YOUR_NAME>",
  text: "  Full name (~/.gitconfig): ",
};

/** A typed value holding a space and a quote, which `Same as:` quotes. */
const TYPED_NAME = "Ana O'Brien Lopez";

/** A setup input: no profiles, no records, nothing offered, unless given. */
function setupInput(
  overrides: Partial<SetupInput> = {},
  flags: SetupFlags = {},
): SetupInput {
  return {
    scan: SCAN,
    config: CONFIG,
    profiles: [],
    records: [],
    isPrivate: false,
    today: "2026-11-29",
    flags,
    differ: { updates: 0, changes: 0, replaced: [], hasSyncPoint: false },
    bootstrapOffered: false,
    ...overrides,
  };
}

/** The placeholder a kept-on question names by its rule's prompt. */
function placeholderOf(prompt: string): string {
  const rule = RULES.entries
    .flatMap((entry) => entry.sanitize ?? [])
    .find((candidate) => candidate.prompt === prompt);
  return rule?.placeholder ?? prompt;
}

/** The step id of the question the plain prompter just printed; `confirm`
 * for the confirm. */
function stepAsked(line: string): string {
  const fixed: readonly (readonly [string, string])[] = [
    [Q1, "profile"],
    [" Label for ", "label"],
    [REACH_QUESTION, "reach"],
    [Q2, "claude"],
    [Q3, "mode"],
    [Q4, "existing"],
    [BOOTSTRAP_QUESTION, "bootstrap"],
    ["Save these choices", "confirm"],
  ];
  const known = fixed.find(([start]) => line.startsWith(start));
  if (known !== undefined) {
    return known[1];
  }
  const folder = /^\S+ uses (\S+) .*Sync this folder too\?/.exec(line);
  if (folder !== null) {
    return `linked:${folder[1]}`;
  }
  const kept = /^Where should (.+?) be remembered\? /.exec(line);
  if (kept !== null) {
    return `value-layer:${placeholderOf(kept[1] ?? "")}`;
  }
  if (line === NAME_ASKED.text) {
    return `value:${NAME_ASKED.placeholder}`;
  }
  throw new Error(`no step for the prompt ${JSON.stringify(line)}`);
}

/** A scripted terminal that answers by step id, each id's answers in turn,
 * and `y` at the confirm; end of input for anything else. Keeps the ids asked
 * and everything written. */
function scriptedById(answers: Readonly<Record<string, readonly string[]>>): {
  readonly io: SetupIo;
  readonly asked: string[];
  readonly output: () => string;
} {
  const asked: string[] = [];
  const left = new Map(
    Object.entries(answers).map(([id, texts]) => [id, [...texts]]),
  );
  let written = "";
  let readAt = 0;
  return {
    asked,
    output: () => written,
    io: {
      write: (text) => {
        written += text;
      },
      readLine: () => {
        // No answer is echoed, so a prompt starts where the last one's answer
        // was read; a retry or a header before it ends in a newline.
        const chunk = written.slice(readAt);
        readAt = written.length;
        const id = stepAsked(chunk.slice(chunk.lastIndexOf("\n") + 1));
        asked.push(id);
        return Promise.resolve(id === "confirm" ? "y" : left.get(id)?.shift());
      },
    },
  };
}

const SAME_AS = /^Same as: mksync (.*)$/m;

/** The `Same as:` line's words, read as a POSIX shell reads them. */
function shellWords(line: string): readonly string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quoted = false;
  let escaped = false;
  for (const char of line) {
    if (escaped) {
      // `quoteToken` writes `'\''`: the backslash makes the quote literal.
      word = (word ?? "") + char;
      escaped = false;
    } else if (quoted) {
      if (char === "'") {
        quoted = false;
      } else {
        word = (word ?? "") + char;
      }
    } else if (char === "'") {
      quoted = true;
      word = word ?? "";
    } else if (char === "\\") {
      escaped = true;
    } else if (char === " ") {
      if (word !== undefined) {
        words.push(word);
      }
      word = undefined;
    } else {
      word = (word ?? "") + char;
    }
  }
  if (word !== undefined) {
    words.push(word);
  }
  return words;
}

/** The flags the `Same as:` line in `output` parses to. */
function sameAsFlags(output: string): SetupFlags {
  const line = SAME_AS.exec(output)?.[1];
  if (line === undefined) {
    throw new Error("no Same as: line");
  }
  const parsed = parseArgs(shellWords(line));
  if (parsed.kind !== "setup") {
    throw new Error(`Same as: parsed to ${parsed.kind}`);
  }
  const { kind: _setup, ...flags } = parsed;
  return flags;
}

async function sameAsRun(
  build: (flags: SetupFlags) => SetupInput,
  flags: SetupFlags,
): Promise<SetupOutcome> {
  const { io } = scriptedById({});
  return runSetup(build({ ...flags, yes: true }), io);
}

interface ParityCase {
  readonly label: string;
  readonly build: (flags: SetupFlags) => SetupInput;
  readonly answers: Readonly<Record<string, readonly string[]>>;
}

/** A new profile with its label and every first answer typed. */
const NEW_WORK: Readonly<Record<string, readonly string[]>> = {
  profile: ["work-9"],
  label: ["acme"],
  reach: [""],
  claude: ["2"],
  mode: ["1"],
  existing: ["1"],
};

const withFolder = (flags: SetupFlags): SetupInput =>
  setupInput(
    {
      linkedFolders: () => [SCRIPTS],
      foundLinked: [SCRIPTS.path],
    },
    flags,
  );

const withValues =
  (values: SetupValues) =>
  (flags: SetupFlags): SetupInput =>
    setupInput({ config: RULES, values: () => Promise.resolve(values) }, flags);

const PARITY_CASES: readonly ParityCase[] = [
  {
    label: "the hostname's match takes its profile",
    build: (flags) =>
      setupInput(
        {
          isPrivate: true,
          profiles: [storedProfile("work-1")],
          records: [WK1_RECORD],
        },
        flags,
      ),
    answers: { profile: [""], existing: ["1"] },
  },
  {
    label: "a new profile with a label",
    build: (flags) => setupInput({}, flags),
    answers: NEW_WORK,
  },
  ...(["1", "2", "3"] as const).map((existing): ParityCase => ({
    label: `existing ${EXISTING_CHOICES[Number(existing) - 1]}`,
    build: (flags) =>
      setupInput({ profiles: [storedProfile("work-1")] }, flags),
    answers: {
      profile: ["2"],
      claude: ["1"],
      mode: ["1"],
      existing: [existing],
    },
  })),
  ...(["y", "n"] as const).map((answer): ParityCase => ({
    label: `the bootstrap offered and answered ${answer}`,
    build: (flags) => setupInput({ bootstrapOffered: true }, flags),
    answers: { ...NEW_WORK, bootstrap: [answer] },
  })),
  ...(["1", "2", "3"] as const).map((choice): ParityCase => ({
    label: `one linked folder answered ${LINKED_FOLDER_CHOICES[Number(choice) - 1]}`,
    build: withFolder,
    answers: { ...NEW_WORK, [`linked:${SCRIPTS.path}`]: [choice] },
  })),
  {
    label: "one value kept on this machine",
    build: withValues({ places: ["<OTHER>"], questions: [] }),
    answers: { ...NEW_WORK, "value-layer:<OTHER>": ["2"] },
  },
  {
    label: "one value typed",
    build: withValues({ places: [], questions: [NAME_ASKED] }),
    answers: { ...NEW_WORK, "value:<YOUR_NAME>": [TYPED_NAME] },
  },
];

describe("setup's Same as: line", () => {
  test.each(PARITY_CASES.map((parity) => [parity.label, parity] as const))(
    "should give flags that make the same record and profile under --yes when %s",
    async (_label, parity) => {
      // Arrange
      const { io, asked, output } = scriptedById(parity.answers);

      // Act
      const asking = await runSetup(parity.build({}), io);
      const flagged = await sameAsRun(parity.build, sameAsFlags(output()));

      // Assert
      expect(asked.at(-1)).toBe("confirm");
      if (!asking.ok || !flagged.ok) {
        throw new Error(
          `expected ok: ${JSON.stringify(asking)} ${JSON.stringify(flagged)}`,
        );
      }
      expect(flagged.record).toEqual(asking.record);
      expect(flagged.profile).toEqual(asking.profile);
      expect(flagged.action).toBe(asking.action);
      expect(flagged.bootstrap).toBe(asking.bootstrap);
    },
  );

  test("should ask no row and print the same line when every row's flag is given", async () => {
    // Arrange
    const build = (flags: SetupFlags): SetupInput =>
      setupInput(
        {
          config: RULES,
          bootstrapOffered: true,
          linkedFolders: () => [SCRIPTS],
          foundLinked: [SCRIPTS.path],
          values: () =>
            Promise.resolve({ places: ["<OTHER>"], questions: [NAME_ASKED] }),
        },
        flags,
      );
    const typed = scriptedById({
      ...NEW_WORK,
      bootstrap: ["y"],
      [`linked:${SCRIPTS.path}`]: ["2"],
      "value-layer:<OTHER>": ["2"],
      "value:<YOUR_NAME>": [TYPED_NAME],
    });
    await runSetup(build({}), typed.io);
    const typedLine = SAME_AS.exec(typed.output())?.[0];
    const given = scriptedById({});

    // Act
    await runSetup(build(sameAsFlags(typed.output())), given.io);

    // Assert
    expect(given.asked).toEqual(["confirm"]);
    expect(typedLine).toBeDefined();
    expect(SAME_AS.exec(given.output())?.[0]).toBe(typedLine);
  });
});

describe("setup's retries", () => {
  test.each([
    ["claude", 3],
    ["mode", 2],
    ["existing", 3],
    [`linked:${SCRIPTS.path}`, 3],
  ] as const)(
    "should say Pick 1 to <n>. when the %s row gets a bad answer",
    async (id, count) => {
      // Arrange
      const { io, asked, output } = scriptedById({
        ...NEW_WORK,
        [id]: ["9", ...(NEW_WORK[id] ?? ["1"])],
      });

      // Act
      await runSetup(withFolder({}), io);

      // Assert
      expect(asked.filter((step) => step === id)).toHaveLength(2);
      expect(output()).toContain(`] Pick 1 to ${count}.\n`);
    },
  );

  test("should give checkValue's reason when a typed value is refused", async () => {
    // Arrange
    const refused = "Ana\u0007";
    const { io, output } = scriptedById({
      ...NEW_WORK,
      "value:<YOUR_NAME>": [refused, TYPED_NAME],
    });

    // Act
    const outcome = await runSetup(
      withValues({ places: [], questions: [NAME_ASKED] })({}),
      io,
    );

    // Assert
    expect(output()).toContain(
      `${NAME_ASKED.text}  That value ${checkValue(refused)}; type it again.\n`,
    );
    expect(outcome.ok && outcome.values.map((answer) => answer.value)).toEqual([
      TYPED_NAME,
    ]);
  });
});

describe("the profile row's validator", () => {
  test("should refuse a digit-only new name", async () => {
    // Arrange
    const { io, asked, output } = scriptedById({
      ...NEW_WORK,
      profile: ["7", "work-9"],
    });

    // Act
    const outcome = await runSetup(setupInput(), io);

    // Assert
    expect(asked.filter((step) => step === "profile")).toHaveLength(2);
    expect(output()).toContain(
      "Pick 1 to 1, or type a new name using a-z, 0-9 and -.\n",
    );
    expect(outcome.ok && outcome.profile.name).toBe("work-9");
  });
});
