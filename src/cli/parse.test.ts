import { describe, expect, test } from "bun:test";
import type { HelpTopic } from "./help.ts";
import { parseArgs } from "./parse.ts";

const EXPORT = {
  kind: "run",
  command: "export",
  force: false,
  preview: false,
  check: false,
  resetValues: false,
  yes: false,
  only: [],
} as const;

const IMPORT = {
  kind: "run",
  command: "import",
  force: false,
  preview: false,
  check: false,
  resetValues: false,
  yes: false,
  only: [],
} as const;

const VERSION = { kind: "version" } as const;

const MACHINE_SHOW = { kind: "machine-show" } as const;

const STATUS = { kind: "status" } as const;

const DOCTOR = { kind: "doctor" } as const;

const UPDATE = { kind: "update" } as const;
const BOOTSTRAP = { kind: "bootstrap", dryRun: false } as const;
const BOOTSTRAP_DRY_RUN = { kind: "bootstrap", dryRun: true } as const;

const DIFF = { kind: "diff", paths: [] } as const;

const CHECK = {
  kind: "run",
  command: "import",
  force: false,
  preview: false,
  check: true,
  resetValues: false,
  yes: false,
  only: [],
} as const;

const PREVIEW = {
  kind: "run",
  command: "export",
  force: false,
  preview: true,
  check: false,
  resetValues: false,
  yes: false,
  only: [],
  narrow: true,
} as const;

const PULL = { kind: "pull", yes: false, force: false, paths: [] } as const;

const PUSH = { kind: "push", yes: false, force: false, paths: [] } as const;

const SETUP = { kind: "setup" } as const;

const COMMIT = { kind: "commit", partial: false, yes: false } as const;

function unknownOption(arg: string): {
  kind: "error";
  message: string;
  code: number;
} {
  return usageError(`Unknown option: ${arg}`);
}

function unexpectedArgument(arg: string): {
  kind: "error";
  message: string;
  code: number;
} {
  return usageError(`ERROR: unexpected argument ${arg}.`);
}

/** Every usage error exits 2 (decision 7). */
function usageError(message: string): {
  kind: "error";
  message: string;
  code: number;
} {
  return { kind: "error", message, code: 2 };
}

/** Decision 4's two lines. */
function unknownCommand(word: string): ReturnType<typeof usageError> {
  return usageError(
    `ERROR: unknown command ${word}\nRun mksync --help for the list of commands.`,
  );
}

/** Decision 5's two lines: the group's error, then its hint. */
function groupError(
  line: string,
  group: string,
): ReturnType<typeof usageError> {
  return usageError(`${line}\nRun mksync ${group} --help for its commands.`);
}

function help(topic: HelpTopic): { kind: "help"; topic: HelpTopic } {
  return { kind: "help", topic };
}

describe("parseArgs help", () => {
  test.each([
    [["--help"], "top"],
    [["-h"], "top"],
    [["--version", "--help"], "top"],
    [["pull", "--help"], "pull"],
    [["pull", "--yes", "--force", "--help"], "pull"],
    [["pull", "dotfiles/x", "-h"], "pull"],
    [["push", "-m", "--help"], "push"],
    [["setup", "--name", "--help"], "setup"],
    [["setting", "--help"], "setting"],
    [["setting", "move", "a", "b", "--to", "base", "--help"], "setting move"],
    [["machine", "retire", "wk1", "--help"], "machine retire"],
    [["profile", "show", "--help"], "profile show"],
    [["profile", "compare", "--help"], "profile compare"],
    [["export", "--help"], "export"],
    [["bootstrap", "--dry-run", "-h"], "bootstrap"],
    [["commit", "-m", "x", "--help"], "commit"],
  ] as const)("should print help for %j", (argv, topic) => {
    expect(parseArgs(argv)).toEqual(help(topic));
  });

  test("should still name an unknown command given --help", () => {
    expect(parseArgs(["bogus"])).toEqual(unknownCommand("bogus"));
    expect(parseArgs(["bogus", "--help"])).toEqual(unknownCommand("bogus"));
  });

  test("should still name an unknown group verb given --help", () => {
    expect(parseArgs(["machine", "edit", "--help"])).toEqual(
      groupError("ERROR: unknown machine command edit", "machine"),
    );
  });

  test("should keep an unknown first option as Unknown option", () => {
    expect(parseArgs(["-x"])).toEqual(unknownOption("-x"));
  });
});

describe("parseArgs", () => {
  test("should run the status when given no argument", () => {
    expect(parseArgs([])).toEqual(STATUS);
    expect(parseArgs([])).toEqual(parseArgs(["status"]));
  });

  test("should name an unknown command", () => {
    expect(parseArgs(["frobnicate"])).toEqual(unknownCommand("frobnicate"));
  });

  test("should print the version for --version", () => {
    expect(parseArgs(["--version"])).toEqual(VERSION);
  });

  test("should refuse an option where the verb belongs", () => {
    expect(parseArgs(["--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should parse a bare export", () => {
    expect(parseArgs(["export"])).toEqual(EXPORT);
  });

  test("should parse a bare import", () => {
    expect(parseArgs(["import"])).toEqual(IMPORT);
  });

  test("should parse export --preview", () => {
    expect(parseArgs(["export", "--preview"])).toEqual({
      ...EXPORT,
      preview: true,
    });
  });

  test("should reject export --force as bash does", () => {
    expect(parseArgs(["export", "--force"])).toEqual(unknownOption("--force"));
  });

  test("should parse export --yes", () => {
    expect(parseArgs(["export", "--yes"])).toEqual({
      ...EXPORT,
      yes: true,
    });
  });

  test("should refuse export --preview --yes", () => {
    expect(parseArgs(["export", "--preview", "--yes"])).toEqual(
      usageError("ERROR: --preview and --yes can't be used together."),
    );
  });

  test("should refuse export --yes --preview", () => {
    expect(parseArgs(["export", "--yes", "--preview"])).toEqual(
      usageError("ERROR: --preview and --yes can't be used together."),
    );
  });

  test("should refuse export --diff --preview (diff_flags)", () => {
    expect(parseArgs(["export", "--diff", "--preview"])).toEqual(
      usageError("ERROR: --diff cannot be combined with --preview or --yes."),
    );
  });

  test("should refuse export --diff --yes (diff_flags)", () => {
    expect(parseArgs(["export", "--diff", "--yes"])).toEqual(
      usageError("ERROR: --diff cannot be combined with --preview or --yes."),
    );
  });

  test("should refuse export --preview --reset-values", () => {
    expect(parseArgs(["export", "--preview", "--reset-values"])).toEqual(
      unknownOption("--reset-values"),
    );
  });

  test("should refuse import --yes", () => {
    expect(parseArgs(["import", "--yes"])).toEqual(unknownOption("--yes"));
  });

  test("should parse import --check", () => {
    expect(parseArgs(["import", "--check"])).toEqual({
      ...IMPORT,
      check: true,
    });
  });

  test("should parse import --force", () => {
    expect(parseArgs(["import", "--force"])).toEqual({
      ...IMPORT,
      force: true,
    });
  });

  test("should parse import --reset-values", () => {
    expect(parseArgs(["import", "--reset-values"])).toEqual({
      ...IMPORT,
      resetValues: true,
    });
  });

  test("should refuse import --check --reset-values", () => {
    expect(parseArgs(["import", "--check", "--reset-values"])).toEqual(
      usageError("ERROR: --check cannot be combined with --reset-values."),
    );
  });

  test("should refuse import --reset-values --check", () => {
    expect(parseArgs(["import", "--reset-values", "--check"])).toEqual(
      usageError("ERROR: --check cannot be combined with --reset-values."),
    );
  });

  test("should collect one path per repeated --only", () => {
    expect(
      parseArgs(["export", "--only", "dotfiles/a", "--only", "dotfiles/b"]),
    ).toEqual({ ...EXPORT, only: ["dotfiles/a", "dotfiles/b"] });
  });

  test("should collect every path after one --only", () => {
    expect(
      parseArgs(["import", "--only", "/home/user/.gitconfig", "dotfiles/b"]),
    ).toEqual({
      ...IMPORT,
      only: ["/home/user/.gitconfig", "dotfiles/b"],
    });
  });

  test("should stop collecting --only paths at the next option", () => {
    expect(parseArgs(["export", "--only", "dotfiles/a", "--preview"])).toEqual({
      ...EXPORT,
      preview: true,
      only: ["dotfiles/a"],
    });
  });

  test("should parse a check with a picked path", () => {
    expect(parseArgs(["import", "--check", "--only", "dotfiles/a"])).toEqual({
      ...IMPORT,
      check: true,
      only: ["dotfiles/a"],
    });
  });

  test("should refuse an unknown option after export", () => {
    expect(parseArgs(["export", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse an unknown option after import", () => {
    expect(parseArgs(["import", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse import's flag on export", () => {
    expect(parseArgs(["export", "--check"])).toEqual(unknownOption("--check"));
  });

  test("should refuse export's flag on import", () => {
    expect(parseArgs(["import", "--preview"])).toEqual(
      unknownOption("--preview"),
    );
  });

  test("should refuse a stray argument as an unknown option", () => {
    expect(parseArgs(["export", "dotfiles/a"])).toEqual(
      unexpectedArgument("dotfiles/a"),
    );
  });

  test("should refuse --only with no path", () => {
    expect(parseArgs(["import", "--only"])).toEqual(
      usageError("ERROR: --only needs a path."),
    );
  });

  test("should refuse --only followed by another option", () => {
    expect(parseArgs(["import", "--only", "--force"])).toEqual(
      usageError("ERROR: --only needs a path."),
    );
  });

  test("should parse status", () => {
    expect(parseArgs(["status"])).toEqual(STATUS);
  });

  test("should refuse an option after status", () => {
    expect(parseArgs(["status", "--force"])).toEqual(unknownOption("--force"));
  });

  test("should refuse a stray argument after status", () => {
    expect(parseArgs(["status", "extra"])).toEqual(unexpectedArgument("extra"));
  });

  test("should parse doctor", () => {
    expect(parseArgs(["doctor"])).toEqual(DOCTOR);
  });

  test("should refuse an option after doctor", () => {
    expect(parseArgs(["doctor", "--force"])).toEqual(unknownOption("--force"));
  });

  test("should refuse a stray argument after doctor", () => {
    expect(parseArgs(["doctor", "extra"])).toEqual(unexpectedArgument("extra"));
  });

  test("should parse update", () => {
    expect(parseArgs(["update"])).toEqual(UPDATE);
  });

  test("should refuse an option after update", () => {
    expect(parseArgs(["update", "--x"])).toEqual(unknownOption("--x"));
  });

  test("should refuse a stray argument after update", () => {
    expect(parseArgs(["update", "extra"])).toEqual(unexpectedArgument("extra"));
  });

  test("should parse bootstrap", () => {
    expect(parseArgs(["bootstrap"])).toEqual(BOOTSTRAP);
  });

  test("should parse bootstrap --dry-run, repeated or not", () => {
    expect(parseArgs(["bootstrap", "--dry-run"])).toEqual(BOOTSTRAP_DRY_RUN);
    expect(parseArgs(["bootstrap", "--dry-run", "--dry-run"])).toEqual(
      BOOTSTRAP_DRY_RUN,
    );
  });

  test("should refuse an unknown option after bootstrap", () => {
    expect(parseArgs(["bootstrap", "--force"])).toEqual(
      unknownOption("--force"),
    );
  });

  test("should refuse a stray argument after bootstrap", () => {
    expect(parseArgs(["bootstrap", "extra"])).toEqual(
      unexpectedArgument("extra"),
    );
  });

  test("should parse a bare diff", () => {
    expect(parseArgs(["diff"])).toEqual(DIFF);
  });

  test("should parse diff with picked paths", () => {
    expect(
      parseArgs([
        "diff",
        "dotfiles/common/parity/a.conf",
        "/home/user/.gitconfig",
      ]),
    ).toEqual({
      ...DIFF,
      paths: ["dotfiles/common/parity/a.conf", "/home/user/.gitconfig"],
    });
  });

  test("should refuse an option after diff", () => {
    expect(parseArgs(["diff", "--yes"])).toEqual(unknownOption("--yes"));
  });

  test("should parse a bare check", () => {
    expect(parseArgs(["check"])).toEqual(CHECK);
  });

  test("should parse check with picked paths", () => {
    expect(
      parseArgs(["check", "dotfiles/common/parity/a.conf", "b.conf"]),
    ).toEqual({
      ...CHECK,
      only: ["dotfiles/common/parity/a.conf", "b.conf"],
    });
  });

  test("should refuse an option after check", () => {
    expect(parseArgs(["check", "--only", "dotfiles/a"])).toEqual(
      unknownOption("--only"),
    );
  });

  test("should parse preview", () => {
    expect(parseArgs(["preview"])).toEqual(PREVIEW);
  });

  test("should refuse an option after preview", () => {
    expect(parseArgs(["preview", "--yes"])).toEqual(unknownOption("--yes"));
  });

  test("should refuse a stray argument after preview", () => {
    expect(parseArgs(["preview", "dotfiles/a"])).toEqual(
      unexpectedArgument("dotfiles/a"),
    );
  });

  test("should parse pull", () => {
    expect(parseArgs(["pull"])).toEqual(PULL);
  });

  test("should parse pull --yes", () => {
    expect(parseArgs(["pull", "--yes"])).toEqual({ ...PULL, yes: true });
  });

  test("should parse pull --force", () => {
    expect(parseArgs(["pull", "--force"])).toEqual({ ...PULL, force: true });
  });

  test("should parse pull with one path", () => {
    expect(parseArgs(["pull", "dotfiles/common/parity/a.conf"])).toEqual({
      ...PULL,
      paths: ["dotfiles/common/parity/a.conf"],
    });
  });

  test("should parse pull with several paths and both flags", () => {
    expect(parseArgs(["pull", "--yes", "a.conf", "--force", "b.conf"])).toEqual(
      { ...PULL, yes: true, force: true, paths: ["a.conf", "b.conf"] },
    );
  });

  test("should refuse an unknown option after pull", () => {
    expect(parseArgs(["pull", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse a short option after pull", () => {
    expect(parseArgs(["pull", "-x"])).toEqual(unknownOption("-x"));
  });

  test("should parse push", () => {
    expect(parseArgs(["push"])).toEqual(PUSH);
  });

  test("should parse push --yes", () => {
    expect(parseArgs(["push", "--yes"])).toEqual({ ...PUSH, yes: true });
  });

  test("should parse push --force", () => {
    expect(parseArgs(["push", "--force"])).toEqual({ ...PUSH, force: true });
  });

  test("should parse push with one path", () => {
    expect(parseArgs(["push", "dotfiles/common/parity/a.conf"])).toEqual({
      ...PUSH,
      paths: ["dotfiles/common/parity/a.conf"],
    });
  });

  test("should parse push with several paths and -m", () => {
    expect(
      parseArgs(["push", "--yes", "-m", "sync: work", "a.conf", "b.conf"]),
    ).toEqual({
      ...PUSH,
      yes: true,
      message: "sync: work",
      paths: ["a.conf", "b.conf"],
    });
  });

  test("should keep a push -m message that starts with a dash", () => {
    expect(parseArgs(["push", "-m", "--yes"])).toEqual({
      ...PUSH,
      message: "--yes",
    });
  });

  test("should keep the last push -m message", () => {
    expect(parseArgs(["push", "-m", "one", "-m", "two"])).toEqual({
      ...PUSH,
      message: "two",
    });
  });

  test("should refuse push -m with no value", () => {
    expect(parseArgs(["push", "-m"])).toEqual(
      usageError("ERROR: -m needs a value."),
    );
  });

  test("should refuse an unknown option after push", () => {
    expect(parseArgs(["push", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should parse machine show", () => {
    expect(parseArgs(["machine", "show"])).toEqual(MACHINE_SHOW);
  });

  test("should ask for its verbs when machine has no verb", () => {
    expect(parseArgs(["machine"])).toEqual(
      groupError("ERROR: machine needs list, show or retire", "machine"),
    );
  });

  test("should ask for a name when machine retire has none", () => {
    expect(parseArgs(["machine", "retire"])).toEqual(
      usageError("ERROR: machine retire needs a name."),
    );
  });

  test("should name a machine verb that isn't show or retire", () => {
    expect(parseArgs(["machine", "frobnicate"])).toEqual(
      groupError("ERROR: unknown machine command frobnicate", "machine"),
    );
  });

  test("should refuse an option in the machine verb's place", () => {
    expect(parseArgs(["machine", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse an option after machine show", () => {
    expect(parseArgs(["machine", "show", "--force"])).toEqual(
      unknownOption("--force"),
    );
  });

  test("should refuse a stray argument after machine show", () => {
    expect(parseArgs(["machine", "show", "extra"])).toEqual(
      unexpectedArgument("extra"),
    );
  });

  test("should parse machine retire with a name", () => {
    expect(parseArgs(["machine", "retire", "wk1-laptop"])).toEqual({
      kind: "machine-retire",
      target: "wk1-laptop",
      yes: false,
    });
  });

  test("should parse machine retire --yes after the name", () => {
    expect(parseArgs(["machine", "retire", "wk1-laptop", "--yes"])).toEqual({
      kind: "machine-retire",
      target: "wk1-laptop",
      yes: true,
    });
  });

  test("should parse machine retire --yes before the name", () => {
    expect(parseArgs(["machine", "retire", "--yes", "wk1-laptop"])).toEqual({
      kind: "machine-retire",
      target: "wk1-laptop",
      yes: true,
    });
  });

  test("should refuse an unknown option after machine retire", () => {
    expect(parseArgs(["machine", "retire", "--force"])).toEqual(
      unknownOption("--force"),
    );
  });

  test("should refuse a stray argument after the machine retire name", () => {
    expect(parseArgs(["machine", "retire", "wk1-laptop", "extra"])).toEqual(
      unexpectedArgument("extra"),
    );
  });

  test("should ask for its verbs when profile has no verb", () => {
    expect(parseArgs(["profile"])).toEqual(
      groupError("ERROR: profile needs list, show, set, compare or retire", "profile"),
    );
  });

  test("should name a profile verb that isn't one of the group's", () => {
    expect(parseArgs(["profile", "edit"])).toEqual(
      groupError("ERROR: unknown profile command edit", "profile"),
    );
  });

  test("should parse profile show with no name", () => {
    expect(parseArgs(["profile", "show"])).toEqual({ kind: "profile-show" });
  });

  test("should parse profile show with a name", () => {
    expect(parseArgs(["profile", "show", "work1"])).toEqual({
      kind: "profile-show",
      target: "work1",
    });
  });

  test("should refuse a second positional after profile show", () => {
    expect(parseArgs(["profile", "show", "work1", "x"])).toEqual(
      unexpectedArgument("x"),
    );
  });

  test("should refuse an option after profile show", () => {
    expect(parseArgs(["profile", "show", "--yes"])).toEqual(
      unknownOption("--yes"),
    );
  });

  test("should parse profile compare", () => {
    expect(parseArgs(["profile", "compare"])).toEqual({
      kind: "profile-compare",
    });
  });

  test.each([
    ["x", unexpectedArgument("x")],
    ["--yes", unknownOption("--yes")],
  ])("should refuse %s after profile compare", (extra, refusal) => {
    expect(parseArgs(["profile", "compare", extra])).toEqual(refusal);
  });

  test("should ask for a name when profile retire has none", () => {
    expect(parseArgs(["profile", "retire"])).toEqual(
      usageError("ERROR: profile retire needs a name."),
    );
  });

  test("should parse profile retire with a name", () => {
    expect(parseArgs(["profile", "retire", "work-1"])).toEqual({
      kind: "profile-retire",
      target: "work-1",
      yes: false,
    });
  });

  test("should parse profile retire --yes before the name", () => {
    expect(parseArgs(["profile", "retire", "--yes", "work-1"])).toEqual({
      kind: "profile-retire",
      target: "work-1",
      yes: true,
    });
  });

  test("should refuse an unknown option after profile retire", () => {
    expect(parseArgs(["profile", "retire", "work-1", "--force"])).toEqual(
      unknownOption("--force"),
    );
  });

  test("should parse setting list", () => {
    expect(parseArgs(["setting", "list"])).toEqual({ kind: "setting-list" });
  });

  test("should parse setting list --profile", () => {
    expect(parseArgs(["setting", "list", "--profile", "work1"])).toEqual({
      kind: "setting-list",
      profile: "work1",
    });
  });

  test("should refuse a stray argument after setting list", () => {
    expect(parseArgs(["setting", "list", "x"])).toEqual(unexpectedArgument("x"));
  });

  test("should refuse setting list --profile with no value", () => {
    expect(parseArgs(["setting", "list", "--profile"])).toEqual(
      usageError("ERROR: --profile needs a value."),
    );
  });

  test("should refuse setting list --profile given twice", () => {
    expect(
      parseArgs(["setting", "list", "--profile", "a", "--profile", "b"]),
    ).toEqual(usageError("ERROR: --profile is repeated."));
  });

  test("should parse setting move with a key", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "editor.fontSize",
        "--to",
        "base",
      ]),
    ).toEqual({
      kind: "setting-move",
      file: "vscode/settings.json",
      key: "editor.fontSize",
      to: "base",
      dryRun: false,
      yes: false,
    });
  });

  test("should parse setting move --dry-run", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "editor.fontSize",
        "--to",
        "base",
        "--dry-run",
      ]),
    ).toEqual({
      kind: "setting-move",
      file: "vscode/settings.json",
      key: "editor.fontSize",
      to: "base",
      dryRun: true,
      yes: false,
    });
  });

  test("should parse setting move --yes before the positionals", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "--yes",
        "vscode/settings.json",
        "editor.fontSize",
        "--to",
        "base",
      ]),
    ).toEqual({
      kind: "setting-move",
      file: "vscode/settings.json",
      key: "editor.fontSize",
      to: "base",
      dryRun: false,
      yes: true,
    });
  });

  test("should parse setting move of a whole file with no key", () => {
    expect(
      parseArgs(["setting", "move", "git/.gitconfig.local", "--to", "os"]),
    ).toEqual({
      kind: "setting-move",
      file: "git/.gitconfig.local",
      to: "os",
      dryRun: false,
      yes: false,
    });
  });

  test("should ask for every setting verb when setting has no verb", () => {
    expect(parseArgs(["setting"])).toEqual(
      groupError(
        "ERROR: setting needs list, move, hold, unhold or revert",
        "setting",
      ),
    );
  });

  test.each([
    ["hold", "setting-hold"],
    ["unhold", "setting-unhold"],
  ] as const)(
    "should parse setting %s with a key",
    (verb, kind) => {
      expect(
        parseArgs(["setting", verb, "claude/settings.json", "model"]),
      ).toEqual({ kind, file: "claude/settings.json", key: "model" });
    },
  );

  test.each([
    ["hold", "setting-hold"],
    ["unhold", "setting-unhold"],
  ] as const)("should parse setting %s of a whole file", (verb, kind) => {
    expect(parseArgs(["setting", verb, "git/.gitconfig"])).toEqual({
      kind,
      file: "git/.gitconfig",
    });
  });

  test.each(["hold", "unhold", "revert"])(
    "should ask for a file when setting %s has none",
    (verb) => {
      expect(parseArgs(["setting", verb])).toEqual(
        usageError(`ERROR: setting ${verb} needs a file`),
      );
    },
  );

  test.each([
    ["hold", "--yes"],
    ["hold", "--dry-run"],
    ["unhold", "--yes"],
    ["hold", "--to"],
    ["revert", "--to"],
    ["revert", "--profile"],
  ])("should refuse setting %s %s", (verb, flag) => {
    expect(parseArgs(["setting", verb, "a", flag])).toEqual(
      unknownOption(flag),
    );
  });

  test.each(["hold", "unhold", "revert"])(
    "should refuse a third positional after setting %s",
    (verb) => {
      expect(parseArgs(["setting", verb, "a", "b", "c"])).toEqual(
        unexpectedArgument("c"),
      );
    },
  );

  test("should parse setting revert with a key", () => {
    expect(
      parseArgs(["setting", "revert", "vscode/settings.json", "editor.fontSize"]),
    ).toEqual({
      kind: "setting-revert",
      file: "vscode/settings.json",
      key: "editor.fontSize",
      dryRun: false,
      yes: false,
    });
  });

  test("should parse setting revert --dry-run and --yes anywhere", () => {
    expect(
      parseArgs(["setting", "revert", "--yes", "a.conf", "--yes"]),
    ).toEqual({
      kind: "setting-revert",
      file: "a.conf",
      dryRun: false,
      yes: true,
    });
    expect(parseArgs(["setting", "revert", "a.conf", "--dry-run"])).toEqual({
      kind: "setting-revert",
      file: "a.conf",
      dryRun: true,
      yes: false,
    });
  });

  test("should read every word after -- as a file or key", () => {
    expect(
      parseArgs(["setting", "revert", "--yes", "--", "a.json", "-weird"]),
    ).toEqual({
      kind: "setting-revert",
      file: "a.json",
      key: "-weird",
      dryRun: false,
      yes: true,
    });
    expect(parseArgs(["setting", "hold", "--", "--dry-run"])).toEqual({
      kind: "setting-hold",
      file: "--dry-run",
    });
  });

  test("should refuse setting revert with --dry-run and --yes", () => {
    expect(
      parseArgs(["setting", "revert", "a.conf", "--dry-run", "--yes"]),
    ).toEqual(usageError("ERROR: --dry-run and --yes can't be used together"));
  });

  test("should name an unknown setting verb", () => {
    expect(parseArgs(["setting", "copy"])).toEqual(
      groupError("ERROR: unknown setting command copy", "setting"),
    );
  });

  test("should refuse an option in the setting verb's place", () => {
    expect(parseArgs(["setting", "--yes"])).toEqual(unknownOption("--yes"));
  });

  test("should ask for --to when setting move has none", () => {
    expect(
      parseArgs(["setting", "move", "vscode/settings.json", "editor.fontSize"]),
    ).toEqual(usageError("ERROR: missing --to"));
  });

  test("should refuse a --to that isn't a layer", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "a",
        "--to",
        "all",
      ]),
    ).toEqual(usageError("ERROR: --to takes base, os, profile or machine"));
  });

  test("should refuse --to with no value", () => {
    expect(
      parseArgs(["setting", "move", "vscode/settings.json", "a", "--to"]),
    ).toEqual(usageError("ERROR: --to needs a value."));
  });

  test("should refuse --to given twice", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "a",
        "--to",
        "base",
        "--to",
        "os",
      ]),
    ).toEqual(usageError("ERROR: --to is repeated."));
  });

  test("should refuse --dry-run with --yes", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "a",
        "--to",
        "base",
        "--dry-run",
        "--yes",
      ]),
    ).toEqual(usageError("ERROR: --dry-run and --yes can't be used together"));
  });

  test("should refuse a third positional after setting move", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "a",
        "b",
        "--to",
        "base",
      ]),
    ).toEqual(unexpectedArgument("b"));
  });

  test("should refuse setting list --profile followed by an option", () => {
    expect(parseArgs(["setting", "list", "--profile", "--yes"])).toEqual(
      usageError("ERROR: --profile needs a value."),
    );
  });

  test("should refuse --to followed by an option", () => {
    expect(
      parseArgs([
        "setting",
        "move",
        "vscode/settings.json",
        "a",
        "--to",
        "--yes",
      ]),
    ).toEqual(usageError("ERROR: --to needs a value."));
  });

  test("should refuse an unknown option after setting move", () => {
    expect(
      parseArgs(["setting", "move", "f", "--to", "base", "--force"]),
    ).toEqual(unknownOption("--force"));
  });

  test("should ask for a file when setting move has none", () => {
    expect(parseArgs(["setting", "move", "--to", "base"])).toEqual(
      usageError("ERROR: setting move needs a file"),
    );
  });

  test("should parse a bare setup", () => {
    expect(parseArgs(["setup"])).toEqual(SETUP);
  });

  test("should parse setup with every flag", () => {
    expect(
      parseArgs([
        "setup",
        "--name",
        "wk1-laptop",
        "--profile",
        "work-1",
        "--replace",
        "wk1-old",
        "--claude",
        "claude",
        "--mode",
        "pull-only",
        "--existing",
        "keep",
        "--bootstrap",
        "--yes",
      ]),
    ).toEqual({
      kind: "setup",
      name: "wk1-laptop",
      profile: "work-1",
      replace: "wk1-old",
      claude: "claude",
      mode: "pull-only",
      existing: "keep",
      bootstrap: true,
      yes: true,
    });
  });

  test("should parse setup --bootstrap", () => {
    expect(parseArgs(["setup", "--bootstrap"])).toEqual({
      kind: "setup",
      bootstrap: true,
    });
  });

  test("should parse setup --no-bootstrap", () => {
    expect(parseArgs(["setup", "--no-bootstrap"])).toEqual({
      kind: "setup",
      noBootstrap: true,
    });
  });

  test("should refuse --bootstrap with --no-bootstrap in either order", () => {
    const clash = usageError(
      "ERROR: --bootstrap and --no-bootstrap can't be used together",
    );
    expect(parseArgs(["setup", "--bootstrap", "--no-bootstrap"])).toEqual(
      clash,
    );
    expect(parseArgs(["setup", "--no-bootstrap", "--bootstrap"])).toEqual(
      clash,
    );
  });

  test("should parse the repo flags", () => {
    expect(
      parseArgs(["setup", "--create-repo", "my.settings_1", "--repo-folder", "~/s"]),
    ).toEqual({ kind: "setup", createRepo: "my.settings_1", repoFolder: "~/s" });
    expect(parseArgs(["setup", "--clone-repo", "you/mksync-settings"])).toEqual({
      kind: "setup",
      cloneRepo: "you/mksync-settings",
    });
  });

  test("should refuse --create-repo with --clone-repo in either order", () => {
    const clash = usageError(
      "ERROR: --create-repo and --clone-repo can't be used together.",
    );
    expect(parseArgs(["setup", "--create-repo", "a", "--clone-repo", "b/c"])).toEqual(clash);
    expect(parseArgs(["setup", "--clone-repo", "b/c", "--create-repo", "a"])).toEqual(clash);
  });

  test.each([
    ["a space", "my repo"],
    ["a slash", "a/b"],
    [".", "."],
    ["..", ".."],
    ["101 characters", "a".repeat(101)],
  ])("should refuse a --create-repo name with %s", (_label, name) => {
    expect(parseArgs(["setup", "--create-repo", name])).toEqual(
      usageError(
        `ERROR: --create-repo: ${name} isn't a valid repo name (letters, digits, . - and _).`,
      ),
    );
  });

  test.each([
    ["no slash", "noslash"],
    ["two slashes", "a/b/c"],
    ["an empty owner", "/name"],
    ["an owner with a dot", "a.b/name"],
    ["a bad name", "you/my repo"],
  ])("should refuse a --clone-repo value with %s", (_label, value) => {
    expect(parseArgs(["setup", "--clone-repo", value])).toEqual(
      usageError(`ERROR: --clone-repo: ${value} isn't owner/name.`),
    );
  });

  test("should accept every --claude value", () => {
    for (const claude of ["none", "claude", "claude-deepseek"] as const) {
      expect(parseArgs(["setup", "--claude", claude])).toEqual({
        kind: "setup",
        claude,
      });
    }
  });

  test("should accept every --mode value", () => {
    for (const mode of ["push", "pull-only"] as const) {
      expect(parseArgs(["setup", "--mode", mode])).toEqual({
        kind: "setup",
        mode,
      });
    }
  });

  test("should accept every --existing value", () => {
    for (const existing of ["backup", "keep", "stop"] as const) {
      expect(parseArgs(["setup", "--existing", existing])).toEqual({
        kind: "setup",
        existing,
      });
    }
  });

  test("should parse --label as a value flag", () => {
    expect(parseArgs(["setup", "--label", "Big Co"])).toEqual({
      kind: "setup",
      label: "Big Co",
    });
    expect(parseArgs(["setup", "--label"])).toEqual(
      usageError("ERROR: --label needs a value."),
    );
    expect(parseArgs(["setup", "--label", "a", "--label", "b"])).toEqual(
      usageError("ERROR: --label is repeated."),
    );
  });

  test("should refuse a 31-character, empty and slashed --label", () => {
    const refusal =
      "ERROR: --label: use 1 to 30 letters, digits, spaces or .-_&";
    for (const bad of ["x".repeat(31), "", "a/b"]) {
      expect(parseArgs(["setup", "--label", bad])).toEqual(usageError(refusal));
    }
  });

  test("should parse --value with or without the angle brackets", () => {
    // Act
    const bare = parseArgs(["setup", "--value", "YOUR_NAME=Jane"]);
    const bracketed = parseArgs(["setup", "--value", "<YOUR_NAME>=Jane"]);

    // Assert
    expect(bare).toEqual({
      kind: "setup",
      value: [{ placeholder: "<YOUR_NAME>", value: "Jane" }],
    });
    expect(bracketed).toEqual(bare);
  });

  test("should repeat --value in the order given, the later of one key winning", () => {
    // Act
    const parsed = parseArgs([
      "setup",
      "--value",
      "A=1",
      "--value",
      "B=2",
      "--value",
      "A=3",
    ]);

    // Assert
    expect(parsed).toEqual({
      kind: "setup",
      value: [
        { placeholder: "<A>", value: "3" },
        { placeholder: "<B>", value: "2" },
      ],
    });
  });

  test("should refuse an empty --value", () => {
    expect(parseArgs(["setup", "--value", "YOUR_NAME="])).toEqual(
      usageError("ERROR: --value <YOUR_NAME>: empty value"),
    );
  });

  test("should refuse a --value holding placeholder text", () => {
    expect(parseArgs(["setup", "--value", "YOUR_NAME=<HOME>"])).toEqual(
      usageError("ERROR: missing value for <YOUR_NAME>"),
    );
  });

  test("should refuse a --value holding a newline", () => {
    expect(parseArgs(["setup", "--value", "YOUR_NAME=a\nb"])).toEqual(
      usageError("ERROR: --value <YOUR_NAME>: value holds a control character"),
    );
  });

  test("should refuse a --value with no equals sign", () => {
    expect(parseArgs(["setup", "--value", "YOUR_NAME"])).toEqual(
      usageError("ERROR: --value needs KEY=VALUE."),
    );
  });

  test("should keep an equals sign inside a --value", () => {
    expect(parseArgs(["setup", "--value", "URL=a=b"])).toEqual({
      kind: "setup",
      value: [{ placeholder: "<URL>", value: "a=b" }],
    });
  });

  const LINKED = "~/work-tool-1-scripts";

  test("should parse one --linked-folder as its path and choice", () => {
    expect(
      parseArgs(["setup", "--linked-folder", `${LINKED}=machine`]),
    ).toEqual({
      kind: "setup",
      linkedFolder: [{ path: LINKED, choice: "machine" }],
    });
  });

  test("should keep every --linked-folder flag in order, for the flow to take the last", () => {
    // Act
    const parsed = parseArgs([
      "setup",
      "--linked-folder",
      `${LINKED}=machine`,
      "--linked-folder",
      "~/other=no",
      "--linked-folder",
      `${LINKED}=profile`,
    ]);

    // Assert
    expect(parsed).toEqual({
      kind: "setup",
      linkedFolder: [
        { path: LINKED, choice: "machine" },
        { path: "~/other", choice: "no" },
        { path: LINKED, choice: "profile" },
      ],
    });
  });

  test("should split --linked-folder at its last equals sign", () => {
    expect(parseArgs(["setup", "--linked-folder", "a=b=machine"])).toEqual({
      kind: "setup",
      linkedFolder: [{ path: "a=b", choice: "machine" }],
    });
  });

  test.each([
    ["an empty path", "=machine"],
    ["no equals sign", LINKED],
  ])("should refuse a --linked-folder with %s", (_label, text) => {
    expect(parseArgs(["setup", "--linked-folder", text])).toEqual(
      usageError("ERROR: --linked-folder needs PATH=profile|machine|no."),
    );
  });

  test("should refuse a --linked-folder choice outside its list", () => {
    expect(parseArgs(["setup", "--linked-folder", `${LINKED}=yes`])).toEqual(
      usageError("ERROR: --linked-folder must be one of profile, machine, no."),
    );
  });

  test("should refuse a --linked-folder with no value after it", () => {
    expect(parseArgs(["setup", "--linked-folder"])).toEqual(
      usageError("ERROR: --linked-folder needs a value."),
    );
  });

  test.each([
    ["a bare key", "OTHER=machine"],
    ["a key with its brackets", "<OTHER>=machine"],
  ])("should parse --value-layer with %s as the same flag", (_label, text) => {
    expect(parseArgs(["setup", "--value-layer", text])).toEqual({
      kind: "setup",
      valueLayer: [{ placeholder: "<OTHER>", layer: "machine" }],
    });
  });

  test("should keep --value-layer flags in order, the later of one key winning", () => {
    // Act
    const parsed = parseArgs([
      "setup",
      "--value-layer",
      "OTHER=machine",
      "--value-layer",
      "SECOND=profile",
      "--value-layer",
      "<OTHER>=profile",
    ]);

    // Assert
    expect(parsed).toEqual({
      kind: "setup",
      valueLayer: [
        { placeholder: "<OTHER>", layer: "profile" },
        { placeholder: "<SECOND>", layer: "profile" },
      ],
    });
  });

  test.each([
    ["an empty key", "=machine"],
    ["no equals sign", "OTHER"],
  ])("should refuse a --value-layer with %s", (_label, text) => {
    expect(parseArgs(["setup", "--value-layer", text])).toEqual(
      usageError("ERROR: --value-layer needs KEY=profile|machine."),
    );
  });

  test("should refuse a --value-layer choice outside its list", () => {
    expect(parseArgs(["setup", "--value-layer", "OTHER=here"])).toEqual(
      usageError("ERROR: --value-layer must be one of profile, machine."),
    );
  });

  test("should parse --alias as a value flag", () => {
    expect(parseArgs(["setup", "--alias", "desk-a"])).toEqual({
      kind: "setup",
      alias: "desk-a",
    });
    expect(parseArgs(["setup", "--alias"])).toEqual(
      usageError("ERROR: --alias needs a value."),
    );
    expect(parseArgs(["setup", "--alias", "a-b", "--alias", "c-d"])).toEqual(
      usageError("ERROR: --alias is repeated."),
    );
  });

  test("should refuse a --claude value outside its list", () => {
    expect(parseArgs(["setup", "--claude", "opus"])).toEqual(
      usageError(
        "ERROR: --claude must be one of none, claude, claude-deepseek.",
      ),
    );
  });

  test("should refuse a --mode value outside its list", () => {
    expect(parseArgs(["setup", "--mode", "both"])).toEqual(
      usageError("ERROR: --mode must be one of push, pull-only."),
    );
  });

  test("should refuse an --existing value outside its list", () => {
    expect(parseArgs(["setup", "--existing", "merge"])).toEqual(
      usageError("ERROR: --existing must be one of backup, keep, stop."),
    );
  });

  test("should refuse a setup flag with no value", () => {
    expect(parseArgs(["setup", "--name"])).toEqual(
      usageError("ERROR: --name needs a value."),
    );
  });

  test("should refuse a setup flag followed by another flag", () => {
    expect(parseArgs(["setup", "--mode", "--yes"])).toEqual(
      usageError("ERROR: --mode needs a value."),
    );
  });

  test("should refuse a setup flag given twice", () => {
    expect(
      parseArgs(["setup", "--profile", "work-1", "--profile", "work-2"]),
    ).toEqual(usageError("ERROR: --profile is repeated."));
  });

  test("should refuse an unknown option after setup", () => {
    expect(parseArgs(["setup", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse a stray argument after setup", () => {
    expect(parseArgs(["setup", "work-1"])).toEqual(unexpectedArgument("work-1"));
  });

  test("should parse commit with no options", () => {
    expect(parseArgs(["commit"])).toEqual(COMMIT);
  });

  test("should parse commit -m and --partial", () => {
    expect(parseArgs(["commit", "-m", "sync: work", "--partial"])).toEqual({
      ...COMMIT,
      message: "sync: work",
      partial: true,
    });
  });

  test("should keep an -m message that starts with a dash", () => {
    expect(parseArgs(["commit", "-m", "--partial"])).toEqual({
      ...COMMIT,
      message: "--partial",
    });
  });

  test("should keep the last commit -m message", () => {
    expect(parseArgs(["commit", "-m", "one", "-m", "two"])).toEqual({
      ...COMMIT,
      message: "two",
    });
  });

  test("should refuse commit -m with no value", () => {
    expect(parseArgs(["commit", "-m"])).toEqual(
      usageError("ERROR: -m needs a value."),
    );
  });

  test("should refuse an unknown option after commit", () => {
    expect(parseArgs(["commit", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should refuse a stray argument after commit", () => {
    expect(parseArgs(["commit", "work-1"])).toEqual(unexpectedArgument("work-1"));
  });

  test("should treat shadow as an unknown command", () => {
    expect(parseArgs(["shadow"])).toEqual(unknownCommand("shadow"));
  });
});

describe("usage errors exit 2", () => {
  test("should exit 2 on an unknown option", () => {
    expect(parseArgs(["export", "--bogus"])).toEqual(unknownOption("--bogus"));
  });

  test("should exit 2 when the preview verb is given --only", () => {
    expect(parseArgs(["preview", "--only", "dotfiles/a"])).toEqual(
      unknownOption("--only"),
    );
  });

  test("should exit 2 on clashing --preview --yes", () => {
    expect(parseArgs(["export", "--preview", "--yes"])).toEqual(
      usageError("ERROR: --preview and --yes can't be used together."),
    );
  });

  test("should exit 2 on a repeated --profile", () => {
    expect(
      parseArgs(["setup", "--profile", "work-1", "--profile", "personal"]),
    ).toEqual(usageError("ERROR: --profile is repeated."));
  });

  test("should exit 2 on an unknown verb in a group", () => {
    expect(parseArgs(["machine", "edit"])).toEqual(
      groupError("ERROR: unknown machine command edit", "machine"),
    );
  });
});

describe("parseArgs profile set", () => {
  const NEEDS =
    "ERROR: profile set needs a profile and --reach: mksync profile set <name> --reach all|profile";

  test.each([
    [["profile", "set", "work-1", "--reach", "all"]],
    [["profile", "set", "--reach", "all", "work-1"]],
    [["profile", "set", "work-1", "--reach=all"]],
  ])("should read a profile and --reach for %j", (argv) => {
    expect(parseArgs(argv)).toEqual({
      kind: "profile-set",
      target: "work-1",
      reach: "all",
    });
  });

  test("should read the old positional form and mark it", () => {
    expect(parseArgs(["profile", "set", "work-1", "reach", "profile"])).toEqual({
      kind: "profile-set",
      target: "work-1",
      reach: "profile",
      oldForm: true,
    });
  });

  test.each([
    [["profile", "set"]],
    [["profile", "set", "work-1"]],
    [["profile", "set", "work-1", "reach"]],
    [["profile", "set", "--reach", "all"]],
  ])("should name what is missing for %j", (argv) => {
    expect(parseArgs(argv)).toEqual({ kind: "error", code: 2, message: NEEDS });
  });

  test.each([
    [["profile", "set", "work-1", "--reach"], "ERROR: --reach needs a value."],
    [["profile", "set", "work-1", "--reach", "--yes"], "ERROR: --reach needs a value."],
    [["profile", "set", "work-1", "--reach", "wide"], "ERROR: --reach takes all or profile"],
    [
      ["profile", "set", "work-1", "--reach", "all", "--reach", "all"],
      "ERROR: --reach is repeated.",
    ],
    [["profile", "set", "work-1", "x", "--reach", "all"], "ERROR: unexpected argument x."],
    [
      ["profile", "set", "work-1", "label", "x"],
      "ERROR: profile set can only change reach",
    ],
    [
      ["profile", "set", "work-1", "reach", "wide"],
      "ERROR: reach must be all or profile",
    ],
    [["profile", "set", "work-1", "reach", "all", "x"], "ERROR: unexpected argument x."],
    [["profile", "set", "--yes", "reach", "all"], "Unknown option: --yes"],
  ])("should refuse %j", (argv, message) => {
    expect(parseArgs(argv)).toEqual({ kind: "error", code: 2, message });
  });
});

describe("parseArgs joined values and --", () => {
  test("should read a value option joined by = as the option and its value", () => {
    expect(parseArgs(["setting", "list", "--profile=work-1"])).toEqual(
      parseArgs(["setting", "list", "--profile", "work-1"]),
    );
  });

  test("should split at the first = only", () => {
    expect(parseArgs(["setup", "--value=KEY=a=b", "--yes"])).toEqual(
      parseArgs(["setup", "--value", "KEY=a=b", "--yes"]),
    );
  });

  test("should keep an = form of an option that takes no value as typed", () => {
    expect(parseArgs(["pull", "--yes=1"])).toEqual({
      kind: "error",
      code: 2,
      message: "Unknown option: --yes=1",
    });
  });

  test("should keep the argument after a value option as typed when it holds =", () => {
    const parsed = parseArgs(["push", "-m", "--profile=x"]);
    expect(parsed).toMatchObject({ kind: "push", message: "--profile=x" });
  });

  test("should read push --message as -m", () => {
    expect(parseArgs(["push", "--message", "fix"])).toEqual(
      parseArgs(["push", "-m", "fix"]),
    );
    expect(parseArgs(["push", "--message=fix"])).toEqual(
      parseArgs(["push", "-m", "fix"]),
    );
  });

  test("should name --message when it has no value", () => {
    expect(parseArgs(["push", "--message"])).toEqual({
      kind: "error",
      code: 2,
      message: "ERROR: --message needs a value.",
    });
  });

  test.each([
    ["pull", { kind: "pull", paths: ["-x", "--help"] }],
    ["push", { kind: "push", paths: ["-x", "--help"] }],
    ["diff", { kind: "diff", paths: ["-x", "--help"] }],
    ["check", { kind: "run", only: ["-x", "--help"] }],
  ])("should read every argument after -- as a path for %s", (command, want) => {
    expect(parseArgs([command, "--", "-x", "--help"])).toMatchObject(want);
  });

  test("should keep a second -- as a path", () => {
    expect(parseArgs(["diff", "--", "--"])).toMatchObject({
      kind: "diff",
      paths: ["--"],
    });
  });

  test("should refuse -- for a command without paths", () => {
    expect(parseArgs(["status", "--"])).toEqual({
      kind: "error",
      code: 2,
      message: "Unknown option: --",
    });
  });
});

describe("parseArgs list verbs", () => {
  test.each([
    ["machine", "machine-list"],
    ["profile", "profile-list"],
  ] as const)("should parse %s list", (group, kind) => {
    expect(parseArgs([group, "list"])).toEqual({ kind });
  });

  test.each(["machine", "profile"])(
    "should refuse an argument after %s list",
    (group) => {
      expect(parseArgs([group, "list", "x"])).toEqual({
        kind: "error",
        code: 2,
        message: "ERROR: unexpected argument x.",
      });
    },
  );
});

describe("parseArgs help around --", () => {
  test("should still find --help when -- is a value option's value", () => {
    expect(parseArgs(["push", "-m", "--", "--help"])).toEqual({
      kind: "help",
      topic: "push",
    });
  });

  test("should not look for --help after the -- that ends the options", () => {
    expect(parseArgs(["diff", "--", "--help"])).toMatchObject({
      kind: "diff",
      paths: ["--help"],
    });
  });
});

describe("parseArgs --version and repeated flags", () => {
  test.each([
    [["status", "--version"]],
    [["pull", "x", "--version"]],
    [["setting", "list", "--version"]],
  ])("should print the version for %j", (argv) => {
    expect(parseArgs(argv)).toEqual({ kind: "version" });
  });

  test("should count a repeated --version once", () => {
    expect(parseArgs(["--version", "--version"])).toEqual({ kind: "version" });
  });

  test("should let --help win over --version", () => {
    expect(parseArgs(["pull", "--version", "--help"])).toEqual({
      kind: "help",
      topic: "pull",
    });
  });

  test("should not read a --version after -- as the option", () => {
    expect(parseArgs(["diff", "--", "--version"])).toMatchObject({
      kind: "diff",
      paths: ["--version"],
    });
  });

  test.each([
    [["--version", "x"], "ERROR: unexpected argument x."],
    [["--version", "--yes"], "Unknown option: --yes"],
    [["--version", "--version", "x"], "ERROR: unexpected argument x."],
  ])("should refuse %j", (argv, message) => {
    expect(parseArgs(argv)).toEqual({ kind: "error", code: 2, message });
  });

  test.each([
    [["setup", "--yes", "--yes"]],
    [["setup", "--bootstrap", "--bootstrap"]],
    [["setup", "--no-bootstrap", "--no-bootstrap"]],
    [["setting", "move", "a", "b", "--to", "base", "--dry-run", "--dry-run"]],
    [["setting", "move", "a", "b", "--to", "base", "--yes", "--yes"]],
    [["machine", "retire", "x", "--yes", "--yes"]],
    [["profile", "retire", "x", "--yes", "--yes"]],
    [["export", "--yes", "--yes"]],
  ])("should accept a repeated flag in %j", (argv) => {
    expect(parseArgs(argv)).not.toMatchObject({ kind: "error" });
  });

  test("should still refuse a repeated value option", () => {
    expect(parseArgs(["setup", "--mode", "push", "--mode", "push"])).toEqual({
      kind: "error",
      code: 2,
      message: "ERROR: --mode is repeated.",
    });
  });
});

describe("parseArgs --version among other arguments", () => {
  test.each([
    [["foo", "--version"], "ERROR: unknown command foo"],
    [["machine", "bogus", "--version"], "ERROR: unknown machine command bogus"],
    [["profile", "set", "w", "--reach", "--version"], "ERROR: --reach needs a value."],
    [["setup", "--label", "--version"], "ERROR: --label needs a value."],
    [["setting", "move", "--version"], "ERROR: setting move needs a file"],
    [["pull", "--bogus", "--version"], "Unknown option: --bogus"],
  ])("should keep the error for %j", (argv, start) => {
    const parsed = parseArgs(argv);
    expect(parsed.kind).toBe("error");
    expect(parsed.kind === "error" ? parsed.message : "").toStartWith(start);
  });

  test.each([
    [["commit", "-m", "--version"], { kind: "commit", message: "--version" }],
    [["push", "-m", "--version"], { kind: "push", message: "--version" }],
  ])("should read --version after -m as the message for %j", (argv, shape) => {
    expect(parseArgs(argv)).toMatchObject(shape);
  });
});
