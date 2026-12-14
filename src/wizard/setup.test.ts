import { defaultReach } from "../core/config/profile.ts";
import { describe, expect, test } from "bun:test";
import type { Scan } from "../adapters/scan.ts";
import type { LinkedFolder } from "../adapters/store.ts";
import type { Profile } from "../core/config/profile.ts";
import type { ConfigV2, ConfigV2Entry } from "../core/config/types.ts";
import type { MachineRecord } from "../core/machine/record.ts";
import type {
  SetupDiff,
  SetupDiffer,
  SetupFlags,
  SetupInput,
  SetupOutcome,
  SetupValueChoice,
  SetupValueQuestion,
  SetupValues,
  ValueFlag,
  ValueLayerFlag,
} from "./setup.ts";
import { guessProfile, runSetup } from "./setup.ts";

const TODAY = "2026-11-13";

const CONFIG: ConfigV2 = {
  schemaVersion: 2,
  modules: {
    shell: { description: "Shell" },
    git: { description: "Git" },
    gh: { description: "GitHub CLI" },
    vscode: { description: "VS Code" },
    claude: { description: "Claude" },
    "claude-worker": { description: "Worker" },
    gnome: { description: "GNOME", os: ["linux"] },
    "windows-terminal": { description: "Terminal", os: ["windows"] },
  },
  entries: [],
};

function scan(overrides: Partial<Scan> = {}): Scan {
  return {
    os: "linux",
    hostname: "wk1-laptop",
    domain: null,
    gitEmail: null,
    tools: {
      found: ["git", "gh", "claude"],
      missing: ["jq", "code", "tmux", "starship", "wezterm", "htop", "rtk"],
    },
    files: { existing: 0, total: 2 },
    ...overrides,
  };
}

function profile(
  name: string,
  modules: readonly string[] = ["shell", "git"],
): Profile {
  return { name, modules, values: {}, destinations: {}, reach: defaultReach(name), retired: false };
}

function record(overrides: Partial<MachineRecord> = {}): MachineRecord {
  return {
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
    ...overrides,
  };
}

function input(
  overrides: Partial<SetupInput> = {},
  flags: SetupFlags = {},
): SetupInput {
  return {
    scan: scan(),
    config: CONFIG,
    profiles: [],
    records: [],
    isPrivate: false,
    today: TODAY,
    flags,
    differ: differ(),
    ...overrides,
  };
}

function differ(overrides: Partial<SetupDiffer> = {}): SetupDiffer {
  return {
    updates: 0,
    changes: 0,
    replaced: [],
    hasSyncPoint: false,
    ...overrides,
  };
}

/** A scripted terminal: answers in order, then end of input. */
async function run(
  setup: SetupInput,
  answers: readonly string[] = [],
): Promise<{ outcome: SetupOutcome; output: string }> {
  let output = "";
  const queue = [...answers];
  const outcome = await runSetup(setup, {
    write: (text) => {
      output += text;
    },
    readLine: async () => queue.shift(),
  });
  return { outcome, output };
}

/** A scripted terminal where Ctrl-C comes after `answers`: the next read
 * aborts the signal and gives `undefined`, as `setupTerminal` does. */
async function runCancelled(
  setup: SetupInput,
  answers: readonly string[] = [],
): Promise<{ outcome: SetupOutcome; output: string }> {
  let output = "";
  const queue = [...answers];
  const controller = new AbortController();
  const outcome = await runSetup(setup, {
    write: (text) => {
      output += text;
    },
    readLine: async () => {
      const line = queue.shift();
      if (line === undefined) {
        controller.abort();
      }
      return line;
    },
    signal: controller.signal,
  });
  return { outcome, output };
}

const SCAN_BLOCK = [
  "Scanning this machine...",
  "  OS         linux",
  "  Hostname   wk1-laptop",
  "  Domain     none",
  "  Git email  none",
  "  Tools      git, gh, claude (not found: jq, code, tmux, starship, wezterm, htop, rtk)",
  "  Files      0 of 2 linux entries already exist here",
  "",
].join("\n");

const Q1 = "1/4 Which settings group should this machine use? ";
const GUESS_PERSONAL = "Guess: personal (Linux, no domain).";
const Q1_PERSONAL = `${Q1}[1] `;
/** Enter at the label question a new profile other than personal gets. */
const NO_LABEL = "";
const LABEL_QUESTION = (profileName: string): string =>
  ` Label for ${profileName}, to find it in lists (optional): `;
/** Enter at the reach question a new profile gets: its suggested reach. */
const REACH_ENTER = "";
const REACH_ASKS =
  " Should changes made on this machine go to all your machines by default?";
/** The reach question for a new profile other than personal. */
const REACH_WORK = `${REACH_ASKS} [y/N] `;
/** The reach question for a new personal profile. */
const REACH_PERSONAL = `${REACH_ASKS} [Y/n] `;
const Q2 =
  "2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek [2] ";
const Q3 =
  "3/4 Can this machine send changes back? 1) yes, I review each one first  2) no, only receive [1] ";
const Q4 =
  "4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) don't touch my files now [1] ";
const BOOTSTRAP_QUESTION =
  "  Also restore apps and packages from packages/linux (uses sudo)? [y/N] ";
const CONFIRM_QUESTION = "Save these choices and copy the settings? [Y/n] ";
const CONFIRM_STOP_QUESTION = "Save these choices? [Y/n] ";
const CONFIRM_NO_QUESTION = "Save these choices and copy the settings? [y/N] ";
const STOPPED_LINE = "Stopped: nothing was written.";
const STOPPED_EOF_LINE =
  "Stopped: nothing was written. Run it again with --yes to apply without asking.";

/** Contract "This will": the block's lines for the default facts. */
const WILL_RECORD_WORK =
  "This will:\n  - save this machine's record (profile work-1)\n";
const WILL_MATCH =
  "  - leave every file as it is: this machine matches the repo\n";
const WILL_STOP = "  - leave every file as it is\n";
const WILL_KEEP_ALL =
  "  - copy this machine's changed files into the repo folder; mksync push sends them for review\n";

const REPLACED_A = "~/.config/parity/a.conf";
const REPLACED_B = "~/.config/parity/b.conf";
/** Contract "Replace list" for the two files above. */
const REPLACED_BLOCK = [
  "",
  "These files on this machine will be replaced (each keeps a .bak):",
  `  ${REPLACED_A}`,
  `  ${REPLACED_B}`,
  "",
].join("\n");
/** A first run (no sync point) whose import replaces two local files. */
const FIRST_RUN_REPLACES = differ({
  updates: 2,
  replaced: [REPLACED_A, REPLACED_B],
});

/** The four flags that answer every question, without `--yes`. */
const ANSWER_FLAGS: SetupFlags = {
  profile: "work-1",
  claude: "claude",
  mode: "push",
  existing: "backup",
};

const OUT_LINE = "  OUT        dotfiles/common/shell/a.conf";

const BOTH_LINE = "  BOTH       dotfiles/common/shell/b.conf";

/** A sync-point diff that blocks: one `OUT` file. */
const OUT_DIFF = {
  ok: true,
  inCount: 0,
  outCount: 1,
  bothCount: 0,
  unknownCount: 0,
  blocked: [OUT_LINE],
} as const;

const UNKNOWN_LINE = "  ?          dotfiles/common/shell/a.conf";

/** A diff with no sync point: one `?` file no repo version has, and `inCount`
 * files that match an older one. */
function unknownDiff(inCount: number): SetupDiff {
  return {
    ok: true,
    inCount,
    outCount: 0,
    bothCount: 0,
    unknownCount: 1,
    blocked: [UNKNOWN_LINE],
  };
}

describe("runSetup", () => {
  test("should print the contract's layout for answers on stdin", async () => {
    const { outcome, output } = await run(input(), [
      "work-1",
      "",
      "",
      "2",
      "1",
      "1",
      "",
    ]);
    expect(output).toBe(
      [
        SCAN_BLOCK,
        GUESS_PERSONAL,
        "",
        "Profiles on this machine:",
        "  1) personal",
        "",
        `${Q1_PERSONAL}${LABEL_QUESTION("work-1")}${REACH_WORK}${Q2}${Q3}${Q4}`,
        "Machine wk1-laptop: profile work-1, Claude only, push with a preview.",
        "This will:",
        "  - save this machine's record (profile work-1)",
        "  - leave every file as it is: this machine matches the repo",
        "Public name: work-1-linux",
        "Same as: mksync setup --profile work-1 --reach profile --name wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux",
        "Save these choices and copy the settings? [Y/n] ",
      ].join("\n"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.action).toBe("backup");
    expect(outcome.newProfile).toBe(true);
    expect(outcome.replaced).toBe(false);
    expect(outcome.profile).toEqual(
      profile("work-1", ["shell", "git", "gh", "claude", "gnome"]),
    );
    expect(outcome.record).toEqual(record({ alias: "work-1-linux" }));
  });

  test("should go on when the confirm is answered yes", async () => {
    // Arrange
    const setup = input({}, ANSWER_FLAGS);

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, "y"]);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output).toContain(
      "Save these choices and copy the settings? [Y/n] ",
    );
  });

  test("should write nothing when the confirm is answered no", async () => {
    // Arrange
    const setup = input({}, ANSWER_FLAGS);

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, "n"]);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_LINE,
    });
    expect(output.endsWith(CONFIRM_QUESTION)).toBe(true);
  });

  test("should take end of input on the confirm as no", async () => {
    // Arrange
    const setup = input({}, ANSWER_FLAGS);

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_EOF_LINE,
    });
    expect(output.endsWith(CONFIRM_QUESTION)).toBe(true);
  });

  test("should take an empty line on the confirm as yes", async () => {
    // Arrange
    const setup = input({}, ANSWER_FLAGS);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    expect(outcome.ok).toBe(true);
  });

  test("should take --yes without reading the confirm", async () => {
    // Arrange
    const setup = input({}, { ...ANSWER_FLAGS, yes: true });

    // Act
    // With no scripted answers a read would now mean end of input, hence no.
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output).not.toContain("Write the record and apply?");
  });

  test("should ask Write the record? when the answer is stop", async () => {
    // Arrange
    const setup = input({}, { ...ANSWER_FLAGS, existing: "stop" });

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output.endsWith(CONFIRM_STOP_QUESTION)).toBe(true);
    expect(output).not.toContain(CONFIRM_QUESTION);
  });

  test("should ask Write the record? and choose no bootstrap when stop comes with --bootstrap", async () => {
    // Arrange
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, existing: "stop", bootstrap: true },
    );

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output.endsWith(CONFIRM_STOP_QUESTION)).toBe(true);
  });

  test("should ask the bootstrap question before the summary", async () => {
    // Arrange
    const setup = input({ bootstrapOffered: true }, { ...ANSWER_FLAGS });

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "y",
      "",
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(true);
    expect(output.indexOf(BOOTSTRAP_QUESTION)).toBeGreaterThan(-1);
    expect(output.indexOf(BOOTSTRAP_QUESTION)).toBeLessThan(
      output.indexOf("Machine "),
    );
    expect(output).toContain("--alias work-1-linux --bootstrap\n");
  });

  test("should not ask the bootstrap question with --bootstrap", async () => {
    // Arrange
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, yes: true, bootstrap: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(true);
    expect(output).not.toContain("Also restore apps and packages");
    expect(output).toContain(
      "Same as: mksync setup --profile work-1 --reach profile --name wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux --bootstrap\n",
    );
  });

  test("should not ask the bootstrap question with --no-bootstrap", async () => {
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, yes: true, noBootstrap: true },
    );

    const { outcome, output } = await run(setup);

    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output).not.toContain("Also restore apps and packages");
    expect(output).toContain("--alias work-1-linux --no-bootstrap\n");
  });

  test("should skip the bootstrap under --yes alone without reading stdin", async () => {
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, yes: true },
    );

    const { outcome, output } = await run(setup, ["y"]);

    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output).not.toContain("Also restore apps and packages");
    expect(output).toContain("--alias work-1-linux --no-bootstrap\n");
  });

  test("should print --no-bootstrap when the question was answered no", async () => {
    const setup = input({ bootstrapOffered: true }, { ...ANSWER_FLAGS });

    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "n",
      "",
    ]);

    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output).toContain("--alias work-1-linux --no-bootstrap\n");
  });

  test("should print no bootstrap flag when the bootstrap was not offered", async () => {
    const setup = input({}, { ...ANSWER_FLAGS, yes: true, noBootstrap: true });

    const { outcome, output } = await run(setup);

    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output).not.toContain("bootstrap");
  });

  test("should not ask the bootstrap question for the stop answer", async () => {
    // Arrange
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, existing: "stop", yes: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
    expect(output).not.toContain("Also restore apps and packages");
    expect(output).not.toContain("--bootstrap");
  });

  test("should not choose the bootstrap when --bootstrap meets the stop answer", async () => {
    // Arrange
    const setup = input(
      { bootstrapOffered: true },
      { ...ANSWER_FLAGS, existing: "stop", yes: true, bootstrap: true },
    );

    // Act
    const { outcome } = await run(setup);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.bootstrap).toBe(false);
  });

  test("should take every flag and ask nothing", async () => {
    const { outcome, output } = await run(
      input(
        {},
        {
          name: "wk1-laptop",
          profile: "work-1",
          claude: "claude-deepseek",
          mode: "push",
          existing: "keep",
          yes: true,
        },
      ),
    );
    expect(output).not.toContain("1/4");
    expect(output).toContain(
      "Same as: mksync setup --profile work-1 --reach profile --name wk1-laptop --claude claude-deepseek --mode push --existing keep --alias work-1-linux\n",
    );
    expect(output).toContain(
      `Machine wk1-laptop: profile work-1, Claude plus DeepSeek, push with a preview.\n${WILL_RECORD_WORK}${WILL_KEEP_ALL}Public name: work-1-linux\n`,
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.action).toBe("keep");
    expect(outcome.record.pullOnly).toBe(false);
    expect(outcome.record.claude).toBe("claude-deepseek");
    expect(outcome.profile.modules).toEqual([
      "shell",
      "git",
      "gh",
      "claude",
      "claude-worker",
      "gnome",
    ]);
  });

  test("should take each suggestion on --yes", async () => {
    const { outcome } = await run(input({}, { profile: "work-1", yes: true }));
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("claude");
    expect(outcome.record.pullOnly).toBe(false);
    expect(outcome.action).toBe("backup");
  });

  test("should suggest no Claude when the scan didn't find it", async () => {
    const noClaude = scan({
      tools: { found: ["git"], missing: ["gh", "claude"] },
    });
    const { outcome, output } = await run(
      input({ scan: noClaude }, { profile: "work-1", yes: true }),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("none");
    expect(output).toContain("profile work-1, none, push with a preview.");
  });

  test("should take the suggestion on an empty answer and at end of input", async () => {
    const { outcome } = await run(input(), [
      "work-1",
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
      "",
      "",
    ]);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("claude");
    expect(outcome.action).toBe("backup");
  });

  test("should stop with missing --profile when there is no suggestion", async () => {
    const yes = await run(input({}, { yes: true }));
    expect(yes.outcome).toEqual({
      ok: false,
      message: "ERROR: missing --profile",
      code: 2,
    });
    expect(yes.output).toBe(
      `${SCAN_BLOCK}\n${GUESS_PERSONAL}\n\nProfiles on this machine:\n  1) personal\n\n`,
    );
  });

  test("should take the guess at end of input on question 1", async () => {
    const { outcome } = await run(input(), ["", REACH_ENTER, "", "", "", "y"]);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.name).toBe("personal");
  });

  test("should suggest a new work profile by name and ask its label", async () => {
    const setup = input({
      scan: scan({ domain: "corp.example" }),
      profiles: [profile("work-3")],
    });
    const { outcome, output } = await run(setup, [
      "",
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
      "",
      "y",
    ]);
    expect(output).toContain(
      "Guess: new profile work4 (Linux, joined to a domain); other machines' profiles can't be seen while the repo is public, so check the number\n\n",
    );
    expect(output).toContain(
      `${Q1}[work4] ${LABEL_QUESTION("work4")}${REACH_WORK}${Q2}`,
    );
    expect(output).not.toContain("corp.example\n\nProfiles");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.name).toBe("work4");
    expect(outcome.newProfile).toBe(true);
  });

  test("should take a private work guess under --yes", async () => {
    const setup = input(
      {
        scan: scan({ domain: "corp.example" }),
        profiles: [profile("work1"), { ...profile("work2"), retired: true }],
        isPrivate: true,
      },
      { yes: true },
    );
    const { outcome, output } = await run(setup);
    expect(output).toContain(
      "Guess: new profile work3 (Linux, joined to a domain).\n\n",
    );
    expect(output).not.toContain(Q1);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.name).toBe("work3");
  });

  test("should stop under --yes when the work guess is public", async () => {
    const setup = input(
      { scan: scan({ domain: "corp.example" }) },
      { yes: true },
    );
    const { outcome } = await run(setup);
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: missing --profile",
      code: 2,
    });
  });

  test("should print no guess when --profile decides", async () => {
    const { output } = await run(input({}, { profile: "work-1" }), []);
    expect(output).not.toContain("Guess:");
  });

  test("should ask the first question again after a bad answer", async () => {
    const { outcome, output } = await run(input(), [
      "7",
      "Bad_Name",
      "1",
      REACH_ENTER,
      "",
      "",
      "",
      "",
    ]);
    expect(output).toContain(
      `${Q1_PERSONAL}Pick 1 to 1, or type a new name using a-z, 0-9 and -.\n${Q1_PERSONAL}Pick 1 to 1, or type a new name using a-z, 0-9 and -.\n${Q1_PERSONAL}`,
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.name).toBe("personal");
  });

  test("should ask a numbered question again after a bad answer", async () => {
    const { outcome, output } = await run(input({}, { profile: "work-1" }), [
      NO_LABEL,
      REACH_ENTER,
      "9",
      "3",
      "",
      "",
      "",
    ]);
    expect(output).toContain(`${Q2}Pick 1 to 3.\n${Q2}`);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("claude-deepseek");
  });

  test("should ask a question again for a hex or decimal number answer", async () => {
    const { outcome, output } = await run(input({}, { profile: "work-1" }), [
      NO_LABEL,
      REACH_ENTER,
      "0x2",
      "2.0",
      "3",
      "",
      "",
      "",
    ]);
    expect(output).toContain(`${Q2}Pick 1 to 3.\n${Q2}Pick 1 to 3.\n${Q2}`);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("claude-deepseek");
  });

  test("should refuse a machine name equal to the profile flag", async () => {
    const { outcome, output } = await run(
      input({ scan: scan({ hostname: "work-1" }) }, { profile: "work-1" }),
    );
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: machine work-1 can't share its profile's name; use --name <machine>.",
      code: 2,
    });
    expect(
      output.endsWith("Profiles on this machine:\n  1) personal\n\n"),
    ).toBe(true);
    expect(output).not.toContain("1/4");
    expect(output).not.toContain("Machine ");
  });

  test("should refuse a machine name equal to the profile typed at the first question", async () => {
    const { outcome, output } = await run(input(), ["wk1-laptop"]);
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: machine wk1-laptop can't share its profile's name; use --name <machine>.",
      code: 2,
    });
    expect(output).toBe(
      `${SCAN_BLOCK}\n${GUESS_PERSONAL}\n\nProfiles on this machine:\n  1) personal\n\n${Q1_PERSONAL}\n`,
    );
    expect(output).not.toContain("2/4");
  });

  test("should pick a listed profile by number and keep its modules", async () => {
    const work = profile("work-1", ["git"]);
    const { outcome, output } = await run(input({ profiles: [work] }), [
      "2",
      "",
      "",
      "",
      "",
    ]);
    expect(output).toContain("  1) personal\n  2) work-1\n");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.newProfile).toBe(false);
    expect(outcome.profile).toEqual(work);
  });

  test("should list a retired profile's machines but not the profile itself", async () => {
    const setup = input({
      profiles: [profile("work-1"), { ...profile("work-2"), retired: true }],
      records: [
        record({ name: "wk1-desk", hostname: "wk1-desk" }),
        record({ name: "wk1-old", retired: true }),
      ],
    });
    const { output } = await run(setup, ["1"]);
    expect(output).toContain(
      "  1) personal\n  2) work-1      machine wk1-desk\n\n",
    );
  });

  test("should refuse a retired profile named by --profile", async () => {
    const retired = { ...profile("work-1"), retired: true };
    const { outcome, output } = await run(
      input(
        { profiles: [retired] },
        {
          profile: "work-1",
          claude: "claude",
          mode: "push",
          existing: "backup",
          yes: true,
        },
      ),
    );
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: profile work-1 is retired; pick another name.",
      code: 1,
    });
    expect(output).toBe(
      `${SCAN_BLOCK}\nProfiles on this machine:\n  1) personal\n\n`,
    );
    expect(output).not.toContain("Machine ");
  });

  test("should refuse a retired profile typed at the first question", async () => {
    const setup = input({
      profiles: [{ ...profile("work-1"), retired: true }],
    });
    const { outcome, output } = await run(setup, ["work-1"]);
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: profile work-1 is retired; pick another name.",
      code: 1,
    });
    expect(output).toBe(
      `${SCAN_BLOCK}\n${GUESS_PERSONAL}\n\nProfiles on this machine:\n  1) personal\n\n${Q1_PERSONAL}\n`,
    );
    expect(output).not.toContain("2/4");
  });

  test("should suggest the profile of the record with this hostname once private", async () => {
    const setup = input({
      profiles: [profile("work-1")],
      records: [record()],
      isPrivate: true,
    });
    const { outcome, output } = await run(setup, ["", "", ""]);
    expect(output).toContain(
      "Profiles in this repo:\n  1) personal\n  2) work-1      machine wk1-laptop\n" +
        "  This looks like wk1-laptop (same hostname): choosing 2 replaces it.\n\n" +
        `1/4 Which settings group should this machine use? [2] ${Q4}\n`,
    );
    expect(output).toContain(
      "Same as: mksync setup --profile work-1 --replace wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux\n",
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record).toEqual(record({ alias: "work-1-linux" }));
    expect(outcome.replaced).toBe(true);
  });

  test("should not suggest while public", async () => {
    const setup = input({ profiles: [profile("work-1")], records: [record()] });
    const { output } = await run(setup, ["2"]);
    expect(output).not.toContain("This looks like");
    expect(output).toContain(`${Q1_PERSONAL}${Q2}`);
  });

  test("should replace a record from --replace, keeping its answers", async () => {
    const old = record({
      hostname: "wk1-old",
      claude: "none",
      pullOnly: true,
      modules: { add: ["gh"], remove: [] },
    });
    const setup = input(
      { profiles: [profile("work-1")], records: [old], isPrivate: true },
      {
        replace: "wk1-laptop",
        existing: "stop",
      },
    );
    const { outcome, output } = await run(setup, [""]);
    expect(output).not.toContain("1/4");
    expect(output).toContain(
      "Same as: mksync setup --profile work-1 --replace wk1-laptop --claude none --mode pull-only --existing stop\n",
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record).toEqual({
      ...old,
      hostname: "wk1-laptop",
      replaced: [{ hostname: "wk1-old", domain: null, date: TODAY }],
    });
    expect(outcome.replaced).toBe(true);
  });

  test("should refuse keep with a pull-only mode given by flags", async () => {
    const { outcome, output } = await run(
      input(
        {},
        {
          profile: "work-1",
          claude: "claude",
          mode: "pull-only",
          existing: "keep",
        },
      ),
    );
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.",
      code: 1,
    });
    expect(output).toBe(
      `${SCAN_BLOCK}\nProfiles on this machine:\n  1) personal\n\n`,
    );
    expect(output).not.toContain("Machine ");
  });

  test("should refuse keep answered after pull-only", async () => {
    const { outcome, output } = await run(
      input({}, { profile: "work-1", claude: "claude" }),
      [NO_LABEL, REACH_ENTER, "2", "2"],
    );
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.",
      code: 1,
    });
    expect(output).toBe(
      `${SCAN_BLOCK}\nProfiles on this machine:\n  1) personal\n\n${LABEL_QUESTION("work-1")}${REACH_WORK}${Q3}${Q4}\n`,
    );
    expect(output).not.toContain("Machine ");
  });

  test("should refuse --replace of a missing or retired record", async () => {
    const missing = await run(input({}, { replace: "wk1-laptop" }));
    const message =
      "ERROR: no machine wk1-laptop here; records are shared once the repo is private.";
    expect(missing.outcome).toEqual({ ok: false, message, code: 1 });
    expect(missing.output).toBe("");
    const retired = await run(
      input(
        { records: [record({ retired: true })] },
        { replace: "wk1-laptop" },
      ),
    );
    expect(retired.outcome).toEqual({ ok: false, message, code: 1 });
  });

  test("should refuse --name with --replace", async () => {
    const { outcome, output } = await run(
      input({}, { name: "a", replace: "wk1-laptop" }),
    );
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: --name and --replace can't be used together.",
      code: 1,
    });
    expect(output).toBe("");
  });

  test("should refuse a machine that already has a record", async () => {
    const { outcome, output } = await run(
      input({ own: record() }, { profile: "work-1", yes: true }),
    );
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: this machine is already wk1-laptop; use --replace to take over another record.",
      code: 1,
    });
    expect(output).toBe("");
  });

  test("should refuse an invalid machine or profile name", async () => {
    const name = await run(
      input({ scan: scan({ hostname: "wk1_laptop" }) }, { profile: "work-1" }),
    );
    expect(name.outcome).toEqual({
      ok: false,
      message:
        "ERROR: wk1_laptop isn't a valid machine name; use --name <machine>.",
      code: 2,
    });
    expect(name.output).toBe("");
    const flag = await run(input({}, { profile: "Work" }));
    expect(flag.outcome).toEqual({
      ok: false,
      message: "ERROR: Work isn't a valid profile name; use --profile <name>.",
      code: 2,
    });
  });

  test("should give a new profile windows-terminal on Windows and vscode for code", async () => {
    const windows = scan({
      os: "windows",
      tools: { found: ["code"], missing: [] },
    });
    const { outcome } = await run(
      input({ scan: windows }, { profile: "work-1", yes: true }),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.modules).toEqual([
      "shell",
      "git",
      "vscode",
      "windows-terminal",
    ]);
    expect(outcome.record.os).toBe("windows");
  });

  test("should print the differ line above question 4 with a sync point", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          diff: {
            ok: true,
            inCount: 1,
            outCount: 2,
            bothCount: 0,
            unknownCount: 0,
            blocked: [OUT_LINE],
          },
        }),
      },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, "y"]);

    // Assert
    expect(outcome.ok).toBe(true);
    const line = "  3 file(s) differ: 1 in, 2 out, 0 both.";
    expect(output).toContain(`${line}\n`);
    expect(output.indexOf(line)).toBeLessThan(output.indexOf("Machine "));
  });

  test("should print the history differ line without a sync point", async () => {
    // Arrange
    const setup = input(
      { differ: differ({ updates: 2, diff: unknownDiff(1) }) },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup);

    // Assert
    expect(output).toContain(
      "  2 file(s) differ: 1 in, 1 unknown. No sync is recorded on this machine, so these were compared with the repo's history.\n",
    );
  });

  test("should suggest keep in push mode when a file is ? without a sync point", async () => {
    // Arrange
    const setup = input(
      { differ: differ({ updates: 1, diff: unknownDiff(0) }) },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.action).toBe("keep");
    expect(output).toContain("  3) don't touch my files now [2] ");
  });

  test.each([
    ["a ? file", { updates: 1, diff: unknownDiff(0) }],
    ["an OUT file", { hasSyncPoint: true, updates: 1, diff: OUT_DIFF }],
  ] as const)(
    "should suggest don't touch in pull-only mode when the diff has %s",
    async (_label, given) => {
      // Arrange
      const setup = input(
        { differ: differ(given) },
        { profile: "work-1", claude: "claude", mode: "pull-only" },
      );

      // Act
      const { outcome, output } = await run(setup, [
        NO_LABEL,
        REACH_ENTER,
        "",
        "",
      ]);

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.action).toBe("stop");
      expect(output).toContain("  3) don't touch my files now [3] ");
    },
  );

  test("should suggest keep when the diff failed and an existing file would change", async () => {
    // Arrange
    const setup = input(
      { differ: differ({ updates: 1, diff: { ok: false } }) },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    expect(output).toContain("  3) don't touch my files now [2] ");
  });

  test("should suggest back up and replace and guard nothing when a failed diff only creates files", async () => {
    // Arrange
    const setup = input(
      { differ: differ({ changes: 1, diff: { ok: false } }) },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "y",
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.action).toBe("backup");
    expect(output).toContain("  3) don't touch my files now [1] ");
    expect(output).not.toContain("Could not tell which side is newer");
  });

  test("should print the replace list, then the ? guard block, and refuse --yes without a sync point", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          updates: 1,
          replaced: ["~/.config/parity/a.conf"],
          diff: unknownDiff(0),
        }),
      },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: 1 file(s) hold changes no repo version has, and setup would overwrite them.\n" +
        "Run mksync setup --existing keep to push them first, or run it without --yes to confirm.",
      code: 1,
    });
    expect(output).toContain(
      "These files on this machine will be replaced (each keeps a .bak):\n" +
        "  ~/.config/parity/a.conf\n" +
        `${UNKNOWN_LINE}\n` +
        "  1 file(s) hold changes no repo version has; back up and replace overwrites them (each keeps a .bak).\n",
    );
  });

  test("should print the could-not-tell differ line after a failed diff", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({ hasSyncPoint: true, updates: 2, diff: { ok: false } }),
      },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup);

    // Assert
    expect(output).toContain(
      "  2 file(s) differ; could not tell which side is newer.\n",
    );
  });

  test("should print no differ line when nothing differs", async () => {
    // Arrange
    const setup = input({}, ANSWER_FLAGS);

    // Act
    const { output } = await run(setup);

    // Assert
    expect(output).not.toContain("file(s) differ");
  });

  test("should suggest keep when a push would overwrite an OUT file", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          diff: {
            ok: true,
            inCount: 0,
            outCount: 1,
            bothCount: 0,
            unknownCount: 0,
            blocked: [OUT_LINE],
          },
        }),
      },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.action).toBe("keep");
    expect(output).toContain("  3) don't touch my files now [2] ");
  });

  test("should suggest back up and replace when the diff has only IN lines", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          diff: {
            ok: true,
            inCount: 1,
            outCount: 0,
            bothCount: 0,
            unknownCount: 0,
            blocked: [],
          },
        }),
      },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { output } = await run(setup, [""]);

    // Assert
    expect(output).toContain("  3) don't touch my files now [1] ");
  });

  test("should print the guard block and a [y/N] confirm for backup with an OUT file", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          updates: 1,
          diff: OUT_DIFF,
        }),
      },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, "y"]);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output).toContain(
      `${OUT_LINE}\n  1 file(s) changed on this machine since the last sync; back up and replace overwrites them (each keeps a .bak).\n`,
    );
    expect(output).toContain(
      "Save these choices and copy the settings? [y/N] ",
    );
  });

  test("should take end of input on the guarded confirm as no", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          updates: 1,
          diff: OUT_DIFF,
        }),
      },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_LINE,
    });
  });

  test("should refuse --yes after a guard block", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          updates: 1,
          diff: OUT_DIFF,
        }),
      },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: 1 file(s) changed on this machine since the last sync, and setup would overwrite them.\n" +
        "Run mksync setup --existing keep to push them first, or run it without --yes to confirm.",
      code: 1,
    });
    expect(output).toContain(
      `${OUT_LINE}\n  1 file(s) changed on this machine since the last sync; back up and replace overwrites them (each keeps a .bak).\n`,
    );
    expect(output).not.toContain("Write the record and apply?");
  });

  test("should refuse --yes after a failed diff", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({ hasSyncPoint: true, updates: 1, diff: { ok: false } }),
      },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: could not tell which side is newer; run mksync diff to see why, or run setup without --yes to confirm.",
      code: 1,
    });
    expect(output).toContain(
      "  Could not tell which side is newer; back up and replace may overwrite files changed here (each keeps a .bak).\n",
    );
    expect(output).not.toContain("Write the record and apply?");
  });

  test("should guard a BOTH line and count every blocked line", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          hasSyncPoint: true,
          updates: 2,
          diff: {
            ok: true,
            inCount: 0,
            outCount: 1,
            bothCount: 1,
            unknownCount: 0,
            blocked: [OUT_LINE, BOTH_LINE],
          },
        }),
      },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: 2 file(s) changed on this machine since the last sync, and setup would overwrite them.\n" +
        "Run mksync setup --existing keep to push them first, or run it without --yes to confirm.",
      code: 1,
    });
    expect(output).toContain(
      `${OUT_LINE}\n${BOTH_LINE}\n  2 file(s) changed on this machine since the last sync; back up and replace overwrites them (each keeps a .bak).\n`,
    );
  });
});

const FLAGS_ALL: SetupFlags = {
  profile: "work-1",
  claude: "claude",
  mode: "push",
  existing: "backup",
};

const LINKED_SCRIPTS: LinkedFolder = {
  file: ".bashrc",
  path: "~/scripts",
  name: "scripts",
  module: "shell",
  count: 1,
  bytes: 40,
  suggestion: "profile",
};

const LINKED_QUESTION =
  ".bashrc uses ~/scripts (1 file, 40 B). Sync this folder too? " +
  "1) on every work-1 machine  2) only here  3) no";

function scriptsEntry(
  localPath: string,
  file = "linked/scripts",
): ConfigV2Entry {
  return {
    file,
    module: "shell",
    merge: "dir",
    localPath,
    description: `Linked folder ${localPath}`,
  };
}

function linkedInput(
  folders: readonly LinkedFolder[],
  flags: SetupFlags = FLAGS_ALL,
): SetupInput {
  return input({ linkedFolders: () => folders }, flags);
}

/** CONFIG with `claude-worker` limited to `personal` and a `gh` limited to
 * `work-1`, per the contract's "A new profile". */
const CONFIG_WITH_PROFILES: ConfigV2 = {
  ...CONFIG,
  modules: {
    ...CONFIG.modules,
    gh: { description: "GitHub CLI", profiles: ["work-1"] },
    "claude-worker": { description: "Worker", profiles: ["personal"] },
  },
};

/** Every answer as a flag, Claude plus DeepSeek, for `profileName`. */
function deepseekFlags(profileName: string): SetupFlags {
  return {
    name: profileName === "personal" ? "home-desk" : "wk1-laptop",
    profile: profileName,
    claude: "claude-deepseek",
    mode: "push",
    existing: "backup",
    yes: true,
  };
}

describe("runSetup a module's profiles", () => {
  test("should leave claude-worker out of a new work-1 when its profiles name only personal", async () => {
    // Act
    const { outcome } = await run(
      input({ config: CONFIG_WITH_PROFILES }, deepseekFlags("work-1")),
    );

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.claude).toBe("claude-deepseek");
    expect(outcome.profile.modules).toEqual([
      "shell",
      "git",
      "gh",
      "claude",
      "gnome",
    ]);
  });

  test("should add claude-worker to a new personal in the config's module order", async () => {
    // Act
    const { outcome } = await run(
      input({ config: CONFIG_WITH_PROFILES }, deepseekFlags("personal")),
    );

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.modules).toEqual([
      "shell",
      "git",
      "claude",
      "claude-worker",
      "gnome",
    ]);
  });

  test("should keep an existing work-1 that lists claude-worker as it is", async () => {
    // Arrange
    const existing = profile("work-1", [
      "shell",
      "git",
      "claude",
      "claude-worker",
    ]);

    // Act
    const { outcome } = await run(
      input(
        { config: CONFIG_WITH_PROFILES, profiles: [existing] },
        deepseekFlags("work-1"),
      ),
    );

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.modules).toEqual([
      "shell",
      "git",
      "claude",
      "claude-worker",
    ]);
  });
});

describe("runSetup replace list", () => {
  test("should list the replaced files and ask [y/N] when no sync point is recorded", async () => {
    // Arrange
    const setup = input({ differ: FIRST_RUN_REPLACES }, ANSWER_FLAGS);

    // Act
    const { output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    expect(output.endsWith(`${REPLACED_BLOCK}${CONFIRM_NO_QUESTION}`)).toBe(
      true,
    );
  });

  test("should decline on an empty answer after the replace list", async () => {
    // Arrange
    const setup = input({ differ: FIRST_RUN_REPLACES }, ANSWER_FLAGS);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_LINE,
    });
  });

  test("should apply on a typed yes after the replace list", async () => {
    // Arrange
    const setup = input({ differ: FIRST_RUN_REPLACES }, ANSWER_FLAGS);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, "y"]);

    // Assert
    expect(outcome.ok).toBe(true);
  });

  test("should give the --yes hint when end of input answers the replace list", async () => {
    // Arrange
    const setup = input({ differ: FIRST_RUN_REPLACES }, ANSWER_FLAGS);

    // Act
    const { outcome } = await run(setup, [NO_LABEL]);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_EOF_LINE,
    });
  });

  test("should ask [Y/n] with no list when the import replaces nothing", async () => {
    // Arrange
    const setup = input({ differ: differ({ updates: 0 }) }, ANSWER_FLAGS);

    // Act
    const { output } = await run(setup, [NO_LABEL]);

    // Assert
    expect(output.endsWith(CONFIRM_QUESTION)).toBe(true);
    expect(output).not.toContain(REPLACED_A);
  });

  test("should keep the sync point's path when a sync point is recorded", async () => {
    // Arrange
    const setup = input(
      {
        differ: differ({
          ...FIRST_RUN_REPLACES,
          hasSyncPoint: true,
          diff: {
            ok: true,
            inCount: 2,
            outCount: 0,
            bothCount: 0,
            unknownCount: 0,
            blocked: [],
          },
        }),
      },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup, [NO_LABEL]);

    // Assert
    expect(output.endsWith(CONFIRM_QUESTION)).toBe(true);
    expect(output).not.toContain(REPLACED_A);
  });

  test("should list nothing when answer 4 is keep", async () => {
    // Arrange
    const setup = input(
      { differ: FIRST_RUN_REPLACES },
      { ...ANSWER_FLAGS, existing: "keep" },
    );

    // Act
    const { output } = await run(setup, [NO_LABEL]);

    // Assert
    expect(output).not.toContain(REPLACED_A);
  });

  test("should print the list and apply under --yes", async () => {
    // Arrange
    const setup = input(
      { differ: FIRST_RUN_REPLACES },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL]);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output.endsWith(REPLACED_BLOCK)).toBe(true);
  });
});

describe("runSetup linked folders", () => {
  test("should add a profile entry when the answer is this profile", async () => {
    // Arrange
    const setup = linkedInput([LINKED_SCRIPTS]);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "1",
      "",
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.entries).toEqual([scriptsEntry("~/scripts")]);
    expect(outcome.record.entries).toBeUndefined();
    expect(output).toContain(`${LINKED_QUESTION} [1] `);
  });

  test("should add a machine entry when the answer is this machine", async () => {
    // Arrange
    const setup = linkedInput([LINKED_SCRIPTS]);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, "2", ""]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.entries).toBeUndefined();
    expect(outcome.record.entries).toEqual([scriptsEntry("~/scripts")]);
  });

  test("should store the no in the profile's destinations", async () => {
    // Arrange
    const setup = linkedInput([LINKED_SCRIPTS]);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, "3", ""]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.destinations).toEqual({
      "linked: ~/scripts": "no",
    });
    expect(outcome.profile.entries).toBeUndefined();
    expect(outcome.record.entries).toBeUndefined();
  });

  test("should take the suggestion under --yes without asking", async () => {
    // Arrange
    const outside: LinkedFolder = {
      ...LINKED_SCRIPTS,
      path: "/opt/tools",
      name: "tools",
      suggestion: "no",
    };
    const setup = linkedInput([LINKED_SCRIPTS, outside], {
      ...FLAGS_ALL,
      yes: true,
    });

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.entries).toEqual([scriptsEntry("~/scripts")]);
    expect(outcome.profile.destinations).toEqual({
      "linked: /opt/tools": "no",
    });
    expect(output).not.toContain("Sync this folder too?");
  });

  test("should ask again after a bad answer", async () => {
    // Arrange
    const setup = linkedInput([LINKED_SCRIPTS]);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "4",
      "1",
      "",
    ]);

    // Assert
    expect(output).toContain(
      `${LINKED_QUESTION} [1] Pick 1 to 3.\n${LINKED_QUESTION} [1] `,
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.entries).toEqual([scriptsEntry("~/scripts")]);
  });

  test("should number a second folder of the same name in the same layer", async () => {
    // Arrange
    const other: LinkedFolder = {
      ...LINKED_SCRIPTS,
      path: "~/work/scripts",
    };
    const setup = linkedInput([LINKED_SCRIPTS, other]);

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, "1", "1", ""]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.entries).toEqual([
      scriptsEntry("~/scripts"),
      scriptsEntry("~/work/scripts", "linked/scripts-2"),
    ]);
  });

  describe("--linked-folder", () => {
    const FOUND = ["~/scripts"];
    // The app's key reads `$HOME/` as the home; enough of it for the flow.
    const homeKey = (path: string): string =>
      path.replace(/^\$HOME\//, "~/").replace(/\/+$/, "");

    function flagged(
      linkedFolder: NonNullable<SetupFlags["linkedFolder"]>,
      overrides: Partial<SetupInput> = {},
    ): SetupInput {
      return input(
        {
          linkedFolders: () => [LINKED_SCRIPTS],
          foundLinked: FOUND,
          linkedKey: homeKey,
          ...overrides,
        },
        { ...FLAGS_ALL, linkedFolder },
      );
    }

    test("should answer a folder without asking when a flag names it", async () => {
      // Act
      const { outcome, output } = await run(
        flagged([{ path: "~/scripts", choice: "machine" }]),
        [NO_LABEL, REACH_ENTER, ""],
      );

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.record.entries).toEqual([scriptsEntry("~/scripts")]);
      expect(output).not.toContain("Sync this folder too?");
    });

    test("should match the folder spelled as $HOME/ with a trailing slash", async () => {
      // Act
      const { outcome } = await run(
        flagged([{ path: "$HOME/scripts/", choice: "no" }]),
        [NO_LABEL, REACH_ENTER, ""],
      );

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.profile.destinations).toEqual({
        "linked: ~/scripts": "no",
      });
    });

    test("should take the last of two spellings of one folder", async () => {
      // Act
      const { outcome } = await run(
        flagged([
          { path: "~/scripts", choice: "machine" },
          { path: "$HOME/scripts", choice: "profile" },
        ]),
        [NO_LABEL, REACH_ENTER, ""],
      );

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.profile.entries).toEqual([scriptsEntry("~/scripts")]);
      expect(outcome.record.entries).toBeUndefined();
    });

    test("should take the last flag when one spelling repeats after another", async () => {
      // Act
      const { outcome } = await run(
        flagged([
          { path: "~/scripts", choice: "machine" },
          { path: "$HOME/scripts", choice: "profile" },
          { path: "~/scripts", choice: "no" },
        ]),
        [NO_LABEL, REACH_ENTER, ""],
      );

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.profile.entries).toBeUndefined();
      expect(outcome.record.entries).toBeUndefined();
    });

    test("should stop with exit 2 before any question when no folder here matches", async () => {
      // Act
      const { outcome, output } = await run(
        flagged([{ path: "~/nope", choice: "profile" }]),
      );

      // Assert
      expect(outcome).toEqual({
        ok: false,
        message: "ERROR: --linked-folder ~/nope: no linked folder here",
        code: 2,
      });
      expect(output).not.toContain("1/4");
    });

    test("should change nothing for a found folder this run doesn't ask about", async () => {
      // Act
      const { outcome, output } = await run(
        flagged([{ path: "~/scripts", choice: "machine" }], {
          linkedFolders: () => [],
        }),
        [NO_LABEL, REACH_ENTER, ""],
      );

      // Assert
      if (!outcome.ok) throw new Error("expected ok");
      expect(outcome.profile.entries).toBeUndefined();
      expect(outcome.record.entries).toBeUndefined();
      expect(outcome.profile.destinations).toEqual({});
      expect(output).not.toContain("Sync this folder too?");
    });
  });

  test("should ask nothing when there are no linked folders", async () => {
    // Act
    const { output } = await run(input({}, FLAGS_ALL));

    // Assert
    expect(output).not.toContain("Sync this folder too?");
  });
});

describe("guessProfile", () => {
  const PUBLIC = "public";
  const PRIVATE = "private";
  const DOMAIN = "corp.example";

  test("should guess personal on Linux without a domain", () => {
    expect(guessProfile(scan(), [], PUBLIC)).toEqual({
      name: "personal",
      reason: "personal (Linux, no domain).",
      takenByYes: false,
    });
  });

  test("should guess work1 on Linux with a domain", () => {
    const guess = guessProfile(scan({ domain: DOMAIN }), [], PRIVATE);
    expect(guess.name).toBe("work1");
    expect(guess.reason).toBe("new profile work1 (Linux, joined to a domain).");
    expect(guess.reason).not.toContain(DOMAIN);
  });

  test("should guess work1 on Windows and on macOS without a domain", () => {
    expect(guessProfile(scan({ os: "windows" }), [], PRIVATE).reason).toBe(
      "new profile work1 (Windows).",
    );
    expect(guessProfile(scan({ os: "macos" }), [], PRIVATE).reason).toBe(
      "new profile work1 (macOS).",
    );
  });

  test("should number past work1, work-3 and a retired work4", () => {
    const known = ["personal", "work1", "work-3", "work4"];
    expect(guessProfile(scan({ os: "windows" }), known, PRIVATE).name).toBe(
      "work5",
    );
  });

  test("should not count workbench or work-x", () => {
    const known = ["workbench", "work-x", "work"];
    expect(guessProfile(scan({ os: "windows" }), known, PRIVATE).name).toBe(
      "work1",
    );
  });

  test("should add the public note only while public", () => {
    const winScan = scan({ os: "windows" });
    expect(guessProfile(winScan, [], PUBLIC).reason).toBe(
      "new profile work1 (Windows); other machines' profiles can't be seen while the repo is public, so check the number",
    );
    expect(guessProfile(winScan, [], PRIVATE).reason).not.toContain("public");
    expect(guessProfile(scan(), [], PUBLIC).reason).not.toContain("public");
  });

  test("should let --yes take only a private work guess", () => {
    const winScan = scan({ os: "windows" });
    expect(guessProfile(winScan, [], PRIVATE).takenByYes).toBe(true);
    expect(guessProfile(winScan, [], PUBLIC).takenByYes).toBe(false);
    expect(guessProfile(scan(), [], PRIVATE).takenByYes).toBe(false);
  });
});

describe("runSetup profile guess and the hostname match", () => {
  test("should print no guess when the hostname match decides", async () => {
    const setup = input({
      profiles: [profile("work-1")],
      records: [record()],
      isPrivate: true,
    });
    const { output } = await run(setup, ["", "", ""]);
    expect(output).not.toContain("Guess:");
  });
});

describe("runSetup public name", () => {
  const ALL_FLAGS: SetupFlags = {
    name: "wk1-laptop",
    profile: "work-1",
    claude: "claude",
    mode: "push",
    existing: "stop",
    yes: true,
  };

  test("should guess <profile>-<os> and save it", async () => {
    const { outcome, output } = await run(input({}, ALL_FLAGS));
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBe("work-1-linux");
    expect(output).toContain(
      `push with a preview.\n${WILL_RECORD_WORK}${WILL_STOP}Public name: work-1-linux\nSame as: `,
    );
    expect(output).toContain("--existing stop --alias work-1-linux\n");
  });

  test("should take --alias over the guess", async () => {
    const { outcome, output } = await run(
      input({}, { ...ALL_FLAGS, alias: "desk-a" }),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBe("desk-a");
    expect(output).toContain("Public name: desk-a\n");
    expect(output).toContain("--existing stop --alias desk-a\n");
  });

  test("should refuse a bad --alias with exit 2 before any question", async () => {
    const { outcome, output } = await run(
      input({}, { ...ALL_FLAGS, yes: false, alias: "WK1-Laptop" }),
    );
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: 'WK1-Laptop' is this machine's hostname; pick another public name.",
      code: 2,
    });
    expect(output).toBe("");
  });

  test("should refuse an --alias that isn't alias form", async () => {
    const { outcome, output } = await run(
      input({}, { ...ALL_FLAGS, alias: "Desk A" }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok || !("message" in outcome))
      throw new Error("expected error");
    expect(outcome.code).toBe(2);
    expect(outcome.message).toContain("invalid machine alias 'Desk A'");
    expect(output).toBe("");
  });

  test("should keep a replaced record's alias", async () => {
    const { outcome, output } = await run(
      input(
        {
          profiles: [profile("work-1")],
          records: [record({ alias: "old-desk" })],
        },
        {
          replace: "wk1-laptop",
          claude: "claude",
          mode: "push",
          existing: "stop",
          yes: true,
        },
      ),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBe("old-desk");
    expect(output).toContain("Public name: old-desk\n");
    expect(output).toContain("--existing stop --alias old-desk\n");
  });

  test("should let --alias replace a kept alias", async () => {
    const { outcome } = await run(
      input(
        {
          profiles: [profile("work-1")],
          records: [record({ alias: "old-desk" })],
        },
        {
          replace: "wk1-laptop",
          claude: "claude",
          mode: "push",
          existing: "stop",
          alias: "new-desk",
          yes: true,
        },
      ),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBe("new-desk");
  });

  test("should give a pull-only machine no public name", async () => {
    const { outcome, output } = await run(
      input({}, { ...ALL_FLAGS, mode: "pull-only" }),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBeUndefined();
    expect(output).not.toContain("Public name:");
    expect(output).not.toContain("--alias");
  });

  test("should leave the alias out when the guess is refused", async () => {
    const { outcome, output } = await run(
      input(
        { scan: scan({ hostname: "work-1-linux" }) },
        { ...ALL_FLAGS, name: "box1" },
      ),
    );
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.record.alias).toBeUndefined();
    expect(output).not.toContain("Public name:");
  });
});

describe("runSetup label", () => {
  const QUESTIONS_AFTER_LABEL = [Q2, Q3].join("");

  test("should ask a label for a new work profile and keep it", async () => {
    // Arrange
    const setup = input({}, { existing: "stop" });

    // Act
    const { outcome, output } = await run(setup, [
      "work-1",
      "Big Co",
      REACH_ENTER,
      "",
      "",
      "y",
    ]);

    // Assert
    expect(output).toContain(
      `${LABEL_QUESTION("work-1")}${REACH_WORK}${QUESTIONS_AFTER_LABEL}`,
    );
    expect(output).toContain("profile work-1 (Big Co), Claude only");
    expect(output).toContain(
      "--profile work-1 --label 'Big Co' --reach profile --name",
    );
    expect(outcome.ok && outcome.profile.label).toBe("Big Co");
  });

  test("should leave no label for an empty answer", async () => {
    // Act
    const { outcome, output } = await run(input({}, { existing: "stop" }), [
      "work-1",
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
      "y",
    ]);

    // Assert
    expect(output).toContain("profile work-1, Claude only");
    expect(output).not.toContain("--label");
    expect(outcome.ok && Object.hasOwn(outcome.profile, "label")).toBe(false);
  });

  test("should leave no label at end of input", async () => {
    // Act
    const { output } = await run(input({}, { existing: "stop" }), ["work-1"]);

    // Assert
    expect(output).toContain("profile work-1, Claude only");
    expect(output).not.toContain("--label");
  });

  test("should ask again for a bad typed label", async () => {
    // Act
    const { outcome, output } = await run(input({}, { existing: "stop" }), [
      "work-1",
      "a/b",
      "acme",
      REACH_ENTER,
      "",
      "",
      "y",
    ]);

    // Assert
    expect(output).toContain("Use 1 to 30 letters, digits, spaces or .-_&.\n");
    expect(outcome.ok && outcome.profile.label).toBe("acme");
  });

  test("should not ask for personal", async () => {
    // Act
    const { output } = await run(input({}, { existing: "stop" }), ["personal"]);

    // Assert
    expect(output).not.toContain("Label for");
  });

  test("should not ask for an existing profile", async () => {
    // Act
    const { output } = await run(
      input({ profiles: [profile("work-1")] }, { existing: "stop" }),
      ["work-1"],
    );

    // Assert
    expect(output).not.toContain("Label for");
  });

  test("should not ask under --yes or --label", async () => {
    // Act
    const yes = await run(
      input({}, { profile: "work-1", yes: true, existing: "stop" }),
    );
    const flagged = await run(input({}, { existing: "stop", label: "acme" }), [
      "work-1",
    ]);

    // Assert
    expect(yes.output).not.toContain("Label for");
    expect(flagged.output).not.toContain("Label for");
    expect(flagged.output).toContain("profile work-1 (acme)");
    expect(flagged.output).toContain(
      "--profile work-1 --label acme --reach profile --name",
    );
  });

  test("should ask when --profile names a new profile", async () => {
    // Act
    const { outcome, output } = await run(
      input({}, { profile: "work-1", existing: "stop" }),
      ["acme", REACH_ENTER, "", "", "y"],
    );

    // Assert
    expect(output).toContain(LABEL_QUESTION("work-1"));
    expect(outcome.ok && outcome.profile.label).toBe("acme");
  });

  test("should not ask under --yes when --profile names a new profile", async () => {
    // Act
    const { output } = await run(
      input({}, { profile: "work-1", existing: "stop", yes: true }),
    );

    // Assert
    expect(output).not.toContain("Label for");
  });

  test("should stop with exit 2 before any question for --label on an existing profile", async () => {
    // Arrange
    const setup = input(
      { profiles: [profile("work-1")] },
      { profile: "work-1", label: "acme" },
    );

    // Act
    const { outcome, output } = await run(setup);

    // Assert
    expect(output).toBe("");
    expect(outcome).toMatchObject({
      ok: false,
      message: "ERROR: --label names a new profile; work-1 already exists",
      code: 2,
    });
  });

  test("should list, summarise and repeat a stored label", async () => {
    // Arrange
    const labelled = { ...profile("work-1"), label: "acme" };
    const setup = input(
      { profiles: [labelled, profile("work-2")] },
      { profile: "work-1", existing: "stop" },
    );

    // Act
    const { output } = await run(setup);

    // Assert
    expect(output).toContain("  2) work-1  (acme)\n  3) work-2\n");
    expect(output).toContain("profile work-1 (acme), Claude only");
    expect(output).not.toContain("--label");
  });
});

describe("runSetup reach", () => {
  const WORK_STOP: SetupFlags = { profile: "work-1", existing: "stop" };
  const PERSONAL_STOP: SetupFlags = { profile: "personal", existing: "stop" };

  test("should ask [y/N] for a new work profile and take profile on Enter", async () => {
    // Arrange
    const setup = input({}, WORK_STOP);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "",
      "y",
    ]);

    // Assert
    expect(output).toContain(`${LABEL_QUESTION("work-1")}${REACH_WORK}${Q2}`);
    expect(output).toContain("--profile work-1 --reach profile --name");
    expect(outcome.ok && outcome.profile.reach).toBe("profile");
  });

  test("should take all on y and repeat --reach all in Same as", async () => {
    // Arrange
    const setup = input({}, WORK_STOP);

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, "y", "", "", "y"]);

    // Assert
    expect(output).toContain("--profile work-1 --reach all --name");
    expect(outcome.ok && outcome.profile.reach).toBe("all");
  });

  test("should ask [Y/n] for a new personal profile and take all on Enter", async () => {
    // Arrange
    const setup = input({}, PERSONAL_STOP);

    // Act
    const { outcome, output } = await run(setup, [REACH_ENTER, "", "", "y"]);

    // Assert
    expect(output).toContain(`${REACH_PERSONAL}${Q2}`);
    expect(output).toContain("--profile personal --reach all --name");
    expect(outcome.ok && outcome.profile.reach).toBe("all");
  });

  test("should not ask for an existing profile", async () => {
    // Arrange
    const setup = input({ profiles: [profile("work-1")] }, WORK_STOP);

    // Act
    const { outcome, output } = await run(setup, ["", "", "y"]);

    // Assert
    expect(output).not.toContain(REACH_ASKS);
    expect(output).not.toContain("--reach");
    expect(outcome.ok && outcome.profile.reach).toBe("profile");
  });

  test("should not ask when --reach is given and repeat it in Same as", async () => {
    // Arrange
    const setup = input({}, { ...WORK_STOP, reach: "all" });

    // Act
    const { outcome, output } = await run(setup, [NO_LABEL, "", "", "y"]);

    // Assert
    expect(output).not.toContain(REACH_ASKS);
    expect(output).toContain("--profile work-1 --reach all --name");
    expect(outcome.ok && outcome.profile.reach).toBe("all");
  });

  test("should ask again with Answer y or n. after a bad answer", async () => {
    // Arrange
    const setup = input({}, WORK_STOP);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      "maybe",
      "y",
      "",
      "",
      "y",
    ]);

    // Assert
    expect(output).toContain(`${REACH_WORK}Answer y or n.\n${REACH_WORK}${Q2}`);
    expect(outcome.ok && outcome.profile.reach).toBe("all");
  });
});

/** The import's header, printed once before the first `fill` question. */
const VALUE_HEADER = "\n  A few settings need a value for this machine:\n\n";

const NAME_QUESTION: SetupValueQuestion = {
  kind: "fill",
  placeholder: "<YOUR_NAME>",
  text: "  Full name (~/.gitconfig) [Jane Doe]: ",
  guess: { value: "Jane Doe", source: "git-user-name" },
};

const EMAIL_QUESTION: SetupValueQuestion = {
  kind: "fill",
  placeholder: "<YOUR_EMAIL>",
  text: "  Email (~/.gitconfig): ",
};

const TYPED_EMAIL = "jane@example.com";

/** A typed value holding a space, which `Same as:` quotes whole. */
const TYPED_NAME = "Ana Lopez";

/** A values reader that returns `values` and records each choice it got. */
function valuesReader(values: SetupValues): {
  readonly read: (choice: SetupValueChoice) => Promise<SetupValues>;
  readonly choices: SetupValueChoice[];
} {
  const choices: SetupValueChoice[] = [];
  return {
    choices,
    read: (choice) => {
      choices.push(choice);
      return Promise.resolve(values);
    },
  };
}

const TWO_VALUES: SetupValues = {
  places: [],
  questions: [NAME_QUESTION, EMAIL_QUESTION],
};

describe("runSetup terminal review", () => {
  const TERMINAL: Partial<SetupInput> = { prompter: "terminal" };
  const PERSONAL_FLAGS: SetupFlags = {
    ...ANSWER_FLAGS,
    profile: "personal",
    reach: "all",
  };
  const REVIEW_HEADING = "\n-- Review --\n";
  const RUN = "1";
  const BACK = "2";
  const CHANGE = "3";
  const DONT_RUN = "4";
  const count = (text: string, part: string): number =>
    text.split(part).length - 1;

  test("should ask the last asked step again when Back is picked", async () => {
    // Arrange
    const setup = input(TERMINAL, { ...ANSWER_FLAGS, reach: "profile" });

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      BACK,
      "Work laptop",
      RUN,
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.profile.label).toBe("Work laptop");
    expect(count(output, "Step 1 of 1: label\n")).toBe(2);
  });

  test("should drop the bootstrap and show the review again when existing changes to stop", async () => {
    // Arrange
    const setup = input(
      { ...TERMINAL, bootstrapOffered: true },
      { profile: "work-1", claude: "claude", mode: "push" },
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "y",
      CHANGE,
      "3",
      "3",
      RUN,
    ]);

    // Assert
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.action).toBe("stop");
    expect(outcome.bootstrap).toBe(false);
    expect(count(output, REVIEW_HEADING)).toBe(2);
  });

  test("should print the note and the review again when every answer came from a flag", async () => {
    // Arrange
    const setup = input(TERMINAL, PERSONAL_FLAGS);

    // Act
    const { outcome, output } = await run(setup, [BACK, RUN]);

    // Assert
    expect(outcome.ok).toBe(true);
    expect(output).toContain(
      "Every answer came from a flag; nothing to change here.\n",
    );
    expect(count(output, REVIEW_HEADING)).toBe(2);
  });

  test("should decline when Don't run is picked", async () => {
    // Arrange
    const setup = input(TERMINAL, PERSONAL_FLAGS);

    // Act
    const { outcome } = await run(setup, [DONT_RUN]);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      declined: true,
      stopLine: STOPPED_LINE,
    });
  });
});

describe("runSetup cancel", () => {
  const CANCELLED = { ok: false, cancelled: true } as const;

  test("should cancel when Ctrl-C comes at question 1", async () => {
    // Arrange
    const setup = input();

    // Act
    const { outcome, output } = await runCancelled(setup);

    // Assert
    expect(outcome).toEqual(CANCELLED);
    expect(output).not.toContain("Machine ");
  });

  test("should cancel when Ctrl-C comes at a value question", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await runCancelled(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
    ]);

    // Assert
    expect(outcome).toEqual(CANCELLED);
    expect(output).toEndWith(EMAIL_QUESTION.text);
  });

  test("should cancel under --yes when Ctrl-C came before the confirm", async () => {
    // Arrange: every answer is a flag, so nothing is asked and only the
    // confirm can see the Ctrl-C.
    const setup = input({}, { ...ANSWER_FLAGS, yes: true });
    const controller = new AbortController();
    controller.abort();

    // Act
    const outcome = await runSetup(setup, {
      write: () => undefined,
      readLine: () => Promise.resolve(undefined),
      signal: controller.signal,
    });

    // Assert
    expect(outcome).toEqual(CANCELLED);
  });

  test("should cancel when Ctrl-C comes at the confirm", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await runCancelled(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      TYPED_EMAIL,
    ]);

    // Assert
    expect(outcome).toEqual(CANCELLED);
    expect(output).toContain("Machine wk1-laptop:");
  });
});

describe("runSetup value questions", () => {
  test("should ask the values after question 4 and before the summary", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      TYPED_EMAIL,
      "",
    ]);

    // Assert
    expect(output).toContain(
      `${VALUE_HEADER}${NAME_QUESTION.text}${EMAIL_QUESTION.text}\nMachine wk1-laptop:`,
    );
  });

  test("should list each value with its source in the summary's Values block", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      TYPED_EMAIL,
      "",
    ]);

    // Assert
    expect(output).toContain(
      [
        "Public name: work-1-linux",
        "Values:",
        "  <YOUR_NAME> = Jane Doe (git-user-name)",
        `  <YOUR_EMAIL> = ${TYPED_EMAIL} (typed)`,
        "Same as: ",
      ].join("\n"),
    );
  });

  test("should put only typed answers in Same as, quoted when needed", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      TYPED_NAME,
      TYPED_EMAIL,
      "",
    ]);

    // Assert
    expect(output).toContain(
      `--alias work-1-linux --value 'YOUR_NAME=${TYPED_NAME}' --value YOUR_EMAIL=${TYPED_EMAIL}\n`,
    );
  });

  test("should return the answers with the record after a yes", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      TYPED_EMAIL,
      "",
    ]);

    // Assert
    expect(outcome.ok && outcome.values).toEqual([
      {
        kind: "fill",
        placeholder: "<YOUR_NAME>",
        value: "Jane Doe",
        source: "git-user-name",
      },
      {
        kind: "fill",
        placeholder: "<YOUR_EMAIL>",
        value: TYPED_EMAIL,
        source: "typed",
      },
    ]);
  });

  test("should ask nothing after the confirm", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      TYPED_EMAIL,
      "",
      "left over",
    ]);

    // Assert
    expect(output.endsWith(CONFIRM_QUESTION)).toBe(true);
  });

  test("should give the reader the chosen profile, record, action and mode", async () => {
    // Arrange
    const reader = valuesReader(TWO_VALUES);
    const setup = input({ values: reader.read }, ANSWER_FLAGS);

    // Act
    await run(setup, [NO_LABEL, REACH_ENTER, TYPED_EMAIL, ""]);

    // Assert
    expect(reader.choices).toEqual([
      {
        profile: profile("work-1", ["shell", "git", "gh", "claude", "gnome"]),
        record: record({ alias: "work-1-linux" }),
        action: "backup",
        mode: "push",
        replaced: false,
      },
    ]);
  });

  test("should stop without taking the guess at end of input", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await run(setup, []);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: missing value for <YOUR_NAME>",
      code: 1,
    });
    expect(output).not.toContain("Machine wk1-laptop:");
  });

  test("should stop on an empty answer to a question with no guess", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome } = await run(setup, [NO_LABEL, REACH_ENTER, "", ""]);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: missing value for <YOUR_EMAIL>",
      code: 1,
    });
  });

  test("should ask again after an answer holding placeholder text, then stop at end of input", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "<YOUR_EMAIL>",
    ]);

    // Assert
    expect(output).toContain(
      `${EMAIL_QUESTION.text}  That value holds placeholder text; type it again.\n${EMAIL_QUESTION.text}`,
    );
    expect(outcome).toEqual({
      ok: false,
      message: "ERROR: missing value for <YOUR_EMAIL>",
      code: 1,
    });
  });

  test("should ask again after a value with an escape character and take the clean one", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      ANSWER_FLAGS,
    );

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "",
      "jane\u001b[31m@example.com",
      TYPED_EMAIL,
      "",
    ]);

    // Assert
    const retry = "  That value holds a control character; type it again.\n";
    expect(output).toContain(
      `${EMAIL_QUESTION.text}${retry}${EMAIL_QUESTION.text}`,
    );
    expect(output.split(retry)).toHaveLength(2);
    if (!outcome.ok) throw new Error("expected ok");
    expect(
      outcome.values.find((v) => v.placeholder === "<YOUR_EMAIL>")?.value,
    ).toBe(TYPED_EMAIL);
  });

  test("should take every guess under --yes without asking", async () => {
    // Arrange
    const values: SetupValues = { places: [], questions: [NAME_QUESTION] };
    const setup = input(
      { values: valuesReader(values).read },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup, []);

    // Assert
    expect(output).not.toContain(NAME_QUESTION.text);
    expect(output).toContain("  <YOUR_NAME> = Jane Doe (git-user-name)\n");
    expect(outcome.ok).toBe(true);
  });

  test("should stop under --yes on a value with no guess before the summary", async () => {
    // Arrange
    const setup = input(
      { values: valuesReader(TWO_VALUES).read },
      { ...ANSWER_FLAGS, yes: true },
    );

    // Act
    const { outcome, output } = await run(setup, []);

    // Assert
    expect(outcome).toEqual({
      ok: false,
      message:
        "ERROR: missing value for <YOUR_EMAIL>; pass --value YOUR_EMAIL=<value>",
      code: 2,
    });
    expect(output).not.toContain("Machine wk1-laptop:");
  });

  test("should ask the kept-on question before the summary and return its place", async () => {
    // Arrange
    const values: SetupValues = { places: ["<OTHER>"], questions: [] };
    const setup = input({ values: valuesReader(values).read }, ANSWER_FLAGS);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "2",
      "",
    ]);

    // Assert
    expect(output).toContain(
      "Where should <OTHER> be remembered? 1) every work-1 machine 2) only here [1] \nMachine wk1-laptop:",
    );
    expect(outcome.ok && outcome.places).toEqual({ "<OTHER>": "machine" });
  });

  test("should ask the kept-on question again after an answer other than 1 or 2", async () => {
    // Arrange
    const values: SetupValues = { places: ["<OTHER>"], questions: [] };
    const setup = input({ values: valuesReader(values).read }, ANSWER_FLAGS);

    // Act
    const { outcome, output } = await run(setup, [
      NO_LABEL,
      REACH_ENTER,
      "x",
      "2",
      "",
    ]);

    // Assert
    const question =
      "Where should <OTHER> be remembered? 1) every work-1 machine 2) only here [1] ";
    expect(output).toContain(`${question}Pick 1 or 2.\n${question}\n`);
    expect(outcome.ok && outcome.places).toEqual({ "<OTHER>": "machine" });
  });

  test("should print no Values block when nothing is asked", async () => {
    // Arrange
    const values: SetupValues = { places: ["<OTHER>"], questions: [] };
    const setup = input({ values: valuesReader(values).read }, ANSWER_FLAGS);

    // Act
    const { output } = await run(setup, ["", ""]);

    // Assert
    expect(output).not.toContain("Values:");
  });

  test("should show a replace answer taken from the old machine", async () => {
    // Arrange
    const values: SetupValues = {
      places: [],
      questions: [
        {
          kind: "replace",
          placeholder: "<HOME>",
          text: "<HOME> [/home/old] ",
          guess: { value: "/home/old", source: "old machine" },
        },
      ],
    };
    const setup = input({ values: valuesReader(values).read }, ANSWER_FLAGS);

    // Act
    const { output } = await run(setup, [NO_LABEL, REACH_ENTER, "", ""]);

    // Assert
    expect(output).toContain(
      `<HOME> [/home/old] \nMachine wk1-laptop: profile work-1, Claude only, push with a preview.\n${WILL_RECORD_WORK}${WILL_MATCH}Public name: work-1-linux\nValues:\n  <HOME> = /home/old (old machine)\n`,
    );
  });
  describe("--value-layer", () => {
    const KEPT_ON =
      "Where should Other value be remembered? 1) every work-1 machine 2) only here [1] ";
    const ON_MACHINE = { placeholder: "<OTHER>", layer: "machine" } as const;
    const WITH_RULES: ConfigV2 = {
      ...CONFIG,
      entries: [
        {
          file: "git/gitconfig",
          module: "git",
          merge: "whole",
          localPath: "~/.gitconfig",
          sanitize: [
            { placeholder: "<OTHER>", prompt: "Other value" },
            { placeholder: "<HOME>", prompt: "Home folder" },
          ],
        },
      ],
    };
    const ASKS_OTHER: SetupValues = { places: ["<OTHER>"], questions: [] };

    function layered(
      valueLayer: readonly ValueLayerFlag[],
      values: SetupValues = ASKS_OTHER,
      extra: SetupFlags = {},
    ): SetupInput {
      return input(
        { config: WITH_RULES, values: valuesReader(values).read },
        { ...ANSWER_FLAGS, valueLayer, ...extra },
      );
    }

    test("should answer the kept-on question without asking it", async () => {
      // Arrange
      const setup = layered([ON_MACHINE]);

      // Act
      const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

      // Assert
      expect(output).not.toContain(KEPT_ON);
      expect(outcome.ok && outcome.places).toEqual({ "<OTHER>": "machine" });
    });

    test("should take the flag's layer under --yes", async () => {
      // Arrange
      const setup = layered([ON_MACHINE], ASKS_OTHER, { yes: true });

      // Act
      const { outcome } = await run(setup, []);

      // Assert
      expect(outcome.ok && outcome.places).toEqual({ "<OTHER>": "machine" });
    });

    test("should stop on a placeholder no rule uses before any question", async () => {
      // Arrange
      const setup = layered([{ placeholder: "<NOPE>", layer: "machine" }]);

      // Act
      const { outcome, output } = await run(setup);

      // Assert
      expect(outcome).toEqual({
        ok: false,
        message: "ERROR: --value-layer <NOPE>: no rule uses this placeholder",
        code: 2,
      });
      expect(output).toBe("");
    });

    test("should stop on a placeholder the value table places, naming its layer", async () => {
      // Arrange
      const setup = layered([{ placeholder: "<HOME>", layer: "profile" }]);

      // Act
      const { outcome, output } = await run(setup);

      // Assert
      expect(outcome).toEqual({
        ok: false,
        message:
          "ERROR: --value-layer <HOME>: the value table keeps it on machine",
        code: 2,
      });
      expect(output).toBe("");
    });

    test("should change nothing for a placeholder the profile already holds", async () => {
      // Arrange
      const setup = layered([ON_MACHINE], { places: [], questions: [] });

      // Act
      const { outcome, output } = await run(setup, [NO_LABEL, REACH_ENTER, ""]);

      // Assert
      expect(output).not.toContain(KEPT_ON);
      expect(outcome.ok && outcome.places).toEqual({});
    });
  });
  describe("--value", () => {
    const FLAG_NAME = { placeholder: "<YOUR_NAME>", value: "Ana Lopez" };
    const FLAG_EMAIL = { placeholder: "<YOUR_EMAIL>", value: TYPED_EMAIL };
    const WITH_RULES: ConfigV2 = {
      ...CONFIG,
      entries: [
        {
          file: "git/gitconfig",
          module: "git",
          merge: "whole",
          localPath: "~/.gitconfig",
          sanitize: [
            { placeholder: "<YOUR_NAME>", prompt: "Full name" },
            { placeholder: "<YOUR_EMAIL>", prompt: "Email" },
          ],
        },
      ],
    };

    function flagged(
      value: readonly ValueFlag[],
      values: SetupValues = TWO_VALUES,
      extra: SetupFlags = {},
    ): SetupInput {
      return input(
        { config: WITH_RULES, values: valuesReader(values).read },
        { ...ANSWER_FLAGS, value, ...extra },
      );
    }

    test("should answer a question without asking it and mark the source", async () => {
      // Arrange
      const setup = flagged([FLAG_NAME, FLAG_EMAIL]);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).not.toContain(NAME_QUESTION.text);
      expect(output).toContain(
        `Values:\n  <YOUR_NAME> = Ana Lopez (--value)\n  <YOUR_EMAIL> = ${TYPED_EMAIL} (--value)\n`,
      );
    });

    test("should ask only the questions no --value answers", async () => {
      // Arrange
      const setup = flagged([FLAG_NAME]);

      // Act
      const { output } = await run(setup, [TYPED_EMAIL, ""]);

      // Assert
      expect(output).toContain(`${VALUE_HEADER}${EMAIL_QUESTION.text}\n`);
    });

    test("should repeat each --value in Same as, quoted when needed", async () => {
      // Arrange
      const setup = flagged([FLAG_NAME, FLAG_EMAIL]);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain(
        `--alias work-1-linux --value 'YOUR_NAME=Ana Lopez' --value YOUR_EMAIL=${TYPED_EMAIL}\n`,
      );
    });

    test("should stop on a placeholder no rule uses before any question", async () => {
      // Arrange
      const setup = flagged([{ placeholder: "<NOPE>", value: "x" }]);

      // Act
      const { outcome, output } = await run(setup);

      // Assert
      expect(outcome).toEqual({
        ok: false,
        message: "ERROR: --value <NOPE>: no rule uses this placeholder",
        code: 2,
      });
      expect(output).toBe("");
    });

    test("should mark a --value that replaces a saved value", async () => {
      // Arrange
      const saved = { ...record(), values: { "<YOUR_NAME>": "Old" } };
      const setup = input(
        {
          config: WITH_RULES,
          records: [saved],
          isPrivate: true,
          values: valuesReader({ places: [], questions: [] }).read,
        },
        { ...ANSWER_FLAGS, replace: "wk1-laptop", value: [FLAG_NAME] },
      );

      // Act
      const { output, outcome } = await run(setup, [""]);

      // Assert
      expect(output).toContain(
        "  <YOUR_NAME> = Ana Lopez (--value, replaces the saved value)\n",
      );
      expect(outcome.ok && outcome.values[0]?.source).toBe(
        "--value, replaces the saved value",
      );
    });

    test("should mark a replace question answered by --value", async () => {
      // Arrange
      const values: SetupValues = {
        places: [],
        questions: [
          {
            kind: "replace",
            placeholder: "<YOUR_NAME>",
            text: "<YOUR_NAME> [Old] ",
            guess: { value: "Old", source: "old machine" },
          },
        ],
      };
      const setup = flagged([FLAG_NAME], values);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain(
        "  <YOUR_NAME> = Ana Lopez (--value, replaces the saved value)\n",
      );
    });

    test("should take a --value under --yes before a guess", async () => {
      // Arrange
      const setup = flagged([FLAG_NAME, FLAG_EMAIL], TWO_VALUES, {
        yes: true,
      });

      // Act
      const { outcome } = await run(setup);

      // Assert
      expect(
        outcome.ok && outcome.values.map((answer) => answer.value),
      ).toEqual(["Ana Lopez", TYPED_EMAIL]);
    });

    test("should quote a value holding a quote with doubled quotes on Windows", async () => {
      // Arrange
      const setup = input(
        {
          scan: scan({ os: "windows" }),
          config: WITH_RULES,
          values: valuesReader(TWO_VALUES).read,
        },
        {
          ...ANSWER_FLAGS,
          value: [{ ...FLAG_NAME, value: "O'Neil" }, FLAG_EMAIL],
        },
      );

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain("--value 'YOUR_NAME=O''Neil'");
    });

    test("should quote a value holding a quote with '\\'' on Linux", async () => {
      // Arrange
      const setup = flagged([{ ...FLAG_NAME, value: "O'Neil" }, FLAG_EMAIL]);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain("--value 'YOUR_NAME=O'\\''Neil'");
    });

    test("should leave out a value holding a double quote on Windows", async () => {
      // Arrange
      const setup = input(
        {
          scan: scan({ os: "windows" }),
          config: WITH_RULES,
          values: valuesReader(TWO_VALUES).read,
        },
        {
          ...ANSWER_FLAGS,
          value: [{ ...FLAG_NAME, value: 'Ana "A" Lopez' }, FLAG_EMAIL],
        },
      );

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain(
        `--value YOUR_EMAIL=${TYPED_EMAIL}\nSame as: leaves out --value YOUR_NAME (its value holds a ").\n`,
      );
    });

    test("should keep a double quote on Linux in Same as", async () => {
      // Arrange
      const setup = flagged([{ ...FLAG_NAME, value: 'Ana "A"' }, FLAG_EMAIL]);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).toContain(`--value 'YOUR_NAME=Ana "A"'`);
    });

    test("should leave a guessed value out of Same as", async () => {
      // Arrange
      const setup = flagged([FLAG_EMAIL]);

      // Act
      const { output } = await run(setup, [""]);

      // Assert
      expect(output).not.toContain("YOUR_NAME=");
    });
  });
});
