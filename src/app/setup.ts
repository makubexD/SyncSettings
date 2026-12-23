/**
 * `mksync setup` (contract "First run"): run the doctor, read the store and the
 * scan, run the flow (the bootstrap and value questions and the confirm
 * included), write the record and profile with `.user-values.json` and the
 * values asked, run the Ubuntu bootstrap
 * when chosen, then act on the fourth answer (decision 9). The export and
 * import the flow ends with run through the caller's `execute`, so this module
 * never imports `main.ts`.
 */

import { endErrorLines } from "../core/error-line.ts";
import { join } from "node:path";
import { SymlinkRefusal } from "../adapters/atomic.ts";
import { readOrigin, readSyncPoint } from "../adapters/git.ts";
import { isUbuntu, runBuiltInBootstrap } from "../adapters/bootstrap.ts";
import { readScan } from "../adapters/scan.ts";
import { suggestionSources } from "../adapters/suggest.ts";
import type { SuggestionSource } from "../adapters/suggest.ts";
import { layersOf, loadLayers } from "../adapters/snapshot.ts";
import type { Layers } from "../adapters/snapshot.ts";
import {
  readFoundLinkedPaths,
  readLinkedFolders,
  readRepoStore,
  readStore,
  readText,
  writeProfile,
  writeRecord,
  stateLocation,
} from "../adapters/store.ts";
import { isHttpsGitHub, originOwner, originUrl, readVisibility } from "../adapters/visibility.ts";
import { ownerToken } from "../adapters/gh.ts";
import { writeOwnerLogin } from "../adapters/owner-login.ts";
import { executeDoctor } from "./doctor.ts";
import { exportValueAsks, failure, setupTerminal } from "./export.ts";
import {
  blockedLines,
  blockedPaths,
  diffCanTell,
  diffCommand,
  diffCounts,
  pullImportCommand,
} from "./guard.ts";
import { importValueAsks } from "./import.ts";
import type { FetchResult } from "./pull.ts";
import type { ImportValueAsk, SuggestSources } from "./import.ts";
import { isInstalledProgram } from "./update.ts";
import type { ExecuteOptions, Result, SetupTerminal } from "./export.ts";
import type { RunCommand, SetupCommand } from "../cli/parse.ts";
import type { Profile } from "../core/config/profile.ts";
import type {
  ConfigError,
  ConfigV2,
  Os,
  Result as LoadResult,
  SanitizeRule,
} from "../core/config/types.ts";
import { homeForm, linkedFolderKey } from "../core/machine/linked.ts";
import { RECORD_ERROR_PREFIX } from "../core/machine/record.ts";
import type { MachineRecord } from "../core/machine/record.ts";
import { moveUserValues, placeValue } from "../core/machine/values.ts";
import type { ValuePlace } from "../core/machine/values.ts";
import { parseValuesFile } from "../core/values/file.ts";
import { configuredLocal } from "../core/plan/pick.ts";
import { PULL_FAILED } from "../core/plan/uptodate.ts";
import { holdsControlCharacter } from "../core/answer.ts";
import {
  holdsPlaceholder,
  placeholderFiles,
  valueQuestion,
} from "../core/values/hydrate.ts";
import type { Values } from "../core/values/sanitize.ts";
import { runSetup } from "../wizard/setup.ts";
import type { SetupInput } from "../wizard/setup.ts";
import type { RepoReview } from "../wizard/setup-review.ts";
import { colourOn, isTerminal, unicodeOn } from "../wizard/style.ts";
import { COPIED_TO_REPO, SAVED_HERE_ONLY } from "../core/plan/run.ts";
import type {
  ExistingAction,
  SetupDiffer,
  SetupValueAnswer,
  SetupValueChoice,
  SetupValueQuestion,
  SetupValues,
  ValueGuess,
} from "../wizard/setup.ts";

const VALUES_FILE = ".user-values.json";

/** `setup --bootstrap` off Ubuntu, before doctor runs. */
const BOOTSTRAP_ONLY_UBUNTU = "ERROR: --bootstrap is Ubuntu only.";

/** `export --only`'s refusal of a path no selected entry owns (contract
 * "Picking files"). */
const NOT_SYNCED_LINE = / is not synced on this machine\.$/m;

/** After keep's export, once the changes are in the repo folder. */
const PUSHED_LINE =
  "Pushed into the repo folder; commit it with mksync push.\n";

/** After keep's export when every change stayed in this machine's private
 * layers: nothing went into the repo folder, so there is nothing to push. */
const KEPT_HERE_LINE = "Kept on this machine; nothing to push.\n";

/** The line after keep's export: kept here when its summary says files were
 * saved on this machine and none copied to the repo. */
function afterKeepLine(exported: string): string {
  const keptOnly =
    exported.includes(SAVED_HERE_ONLY) && !exported.includes(COPIED_TO_REPO);
  return keptOnly ? KEPT_HERE_LINE : PUSHED_LINE;
}

/** `import --check`, as pull's check runs it, for question 4's differ line. */
const IMPORT_CHECK: RunCommand = pullImportCommand(true, false, []);

/** `import --force`, the import setup runs after the confirm (and the
 * bootstrap's import step runs), whose value questions setup asks first. */
const IMPORT: RunCommand = {
  kind: "run",
  command: "import",
  force: true,
  preview: false,
  check: false,
  resetValues: false,
  yes: false,
  only: [],
};

/**
 * Setup's import options after the confirm, told which files hold this
 * machine's changes (contract "Import", the dropped line): the guard's `OUT`,
 * `BOTH` and `?` files, or every file when its diff can't tell. No diff ran
 * when nothing differed, so nothing is overwritten. After keep nothing is
 * either: its export ran first and sent every such file (a failed diff or
 * export stops setup before the import).
 */
export function setupImportOptions(
  differ: SetupDiffer,
  keeps: boolean,
  options: ExecuteOptions,
): ExecuteOptions {
  const diff = differ.diff;
  if (diff === undefined || keeps) {
    return options;
  }
  return {
    ...options,
    machineChanges: diff.ok ? blockedPaths(diff.blocked) : "all",
  };
}

/** `export --diff`, as pull's diff runs it, for the guard block. */
const DIFF: RunCommand = diffCommand([]);

/** A check line an import would overwrite: `UPDATE`, never `CREATE`. */
const UPDATE_LINE = /^ {2}UPDATE /;

/** The check's summary line when it found changes. */
const WOULD_CHANGE = /^ {2}(\d+) file\(s\) would change\./m;

/** Contract "This will": the check's `<n> file(s) would change`, else 0. */
function changeCount(check: Result): number {
  const match = WOULD_CHANGE.exec(`${check.stdout}${check.stderr}`);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

/** The check's `UPDATE` count; a `CREATE` never counts. */
function updateCount(check: Result): number {
  return `${check.stdout}${check.stderr}`
    .split("\n")
    .filter((line) => UPDATE_LINE.test(line)).length;
}

/**
 * The facts question 4 and the guard read: the import check's `UPDATE` count,
 * whether a sync point is recorded, and, with changes, the diff's counts and
 * `OUT` / `BOTH` / `?` lines (or that it failed). Without a sync point the
 * diff reads the repo's history. Nothing prints here; the wizard renders the
 * lines.
 */
async function readDiffer(
  repoRoot: string,
  state: string,
  home: string,
  execute: (command: RunCommand, options?: ExecuteOptions) => Promise<Result>,
): Promise<SetupDiffer> {
  const check = await execute(IMPORT_CHECK);
  const updates = updateCount(check);
  const changes = changeCount(check);
  // Contract "Replace list": the local paths, in `~/` form.
  const replaced = (check.replaced ?? []).map((path) => homeForm(path, home));
  const hasSyncPoint = (await readSyncPoint(repoRoot, state)) !== undefined;
  if (check.code !== 3) {
    return { updates, changes, replaced, hasSyncPoint };
  }
  const diff = await execute(DIFF);
  if (!diffCanTell(diff)) {
    return { updates, changes, replaced, hasSyncPoint, diff: { ok: false } };
  }
  return {
    updates,
    changes,
    replaced,
    hasSyncPoint,
    diff: { ok: true, ...diffCounts(diff), blocked: blockedLines(diff) },
  };
}

/** Decided 11: the terminal adapter when stdin and stdout are both
 * terminals and `TERM` isn't `dumb`, with colour and symbols by the
 * environment; else the plain prompts. */
export function terminalChoice(
  env: Readonly<Record<string, string | undefined>>,
): Pick<SetupInput, "prompter" | "terminalStyle"> {
  const stdoutTty = process.stdout.isTTY === true;
  if (!isTerminal({ stdinTty: process.stdin.isTTY === true, stdoutTty, env })) {
    return { prompter: "plain" };
  }
  return {
    prompter: "terminal",
    terminalStyle: {
      colour: colourOn(env, stdoutTty),
      unicode: unicodeOn(env, process.platform),
    },
  };
}

/** Contract "Cancel and interrupt": Ctrl-C at a question or the confirm. */
const CANCELLED_LINE = "Cancelled: nothing was written.";
/** Contract "Exit codes": cancelled. */
const CANCELLED_CODE = 130;

/** Today as `YYYY-MM-DD` in the machine's own time zone. */
function localDate(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The `.user-values.json` placeholders the value table leaves as `ask` and
 * neither the profile nor the record holds: each gets the `kept on` question
 * (contract "Values on a machine"). */
function placesToAsk(
  values: Values,
  profile: Profile,
  record: MachineRecord,
): readonly string[] {
  return Object.keys(values).filter(
    (placeholder) =>
      placeValue(placeholder) === "ask" &&
      !Object.hasOwn(profile.values, placeholder) &&
      !Object.hasOwn(record.values, placeholder),
  );
}

/**
 * Contract "Replace": each machine value of a taken-over record is asked again
 * with a fresh guess for this machine as the suggestion: its rule's `suggest`
 * sources, then the environment variable its `defaultEnv` names. A value no
 * rule can guess keeps the old machine's value as the suggestion
 * (`old machine`). shortcut: only the config's own rules are read, not a rule
 * a profile's or record's `entries` add.
 */
async function replaceQuestions(
  sources: SetupValueSources,
  choice: SetupValueChoice,
): Promise<SetupValueQuestion[]> {
  if (!choice.replaced) {
    return [];
  }
  const held = Object.entries(choice.record.values);
  const rules = sources.config.entries
    .flatMap((entry) => entry.sanitize ?? [])
    .filter((rule) =>
      held.some(([placeholder]) => placeholder === rule.placeholder),
    );
  const found = rules.length > 0 ? await sources.suggest(rules) : {};
  const env = sources.env ?? process.env;
  const files = placeholderFiles(
    sources.config.entries.map((entry) => ({
      rules: entry.sanitize ?? [],
      file: configuredLocal(entry, sources.os),
    })),
  );
  return held.map(([placeholder, old]) => {
    const fresh = freshGuess(placeholder, rules, found, env);
    const guess: ValueGuess = fresh ?? { value: old, source: "old machine" };
    // A held value no config rule names has no prompt: its placeholder stands in.
    const prompt =
      rules.find((rule) => rule.placeholder === placeholder)?.prompt ??
      placeholder;
    return {
      kind: "replace",
      placeholder,
      text: valueQuestion(
        prompt,
        (files.get(placeholder) ?? []).filter((file) => file !== ""),
        guess.value,
      ),
      guess,
    };
  });
}

/** This machine's guess for a placeholder: the first rule's answered source,
 * else a usable `defaultEnv` variable; `undefined` when neither answers. */
function freshGuess(
  placeholder: string,
  rules: readonly SanitizeRule[],
  found: Readonly<Record<string, SuggestionSource>>,
  env: Readonly<Record<string, string | undefined>>,
): ValueGuess | undefined {
  if (Object.hasOwn(found, placeholder)) {
    return found[placeholder];
  }
  for (const rule of rules) {
    const value =
      rule.placeholder === placeholder && rule.defaultEnv !== undefined
        ? env[rule.defaultEnv]
        : undefined;
    if (
      value !== undefined &&
      value !== "" &&
      !holdsPlaceholder(value) &&
      !holdsControlCharacter(value)
    ) {
      return { value, source: "defaultEnv" };
    }
  }
  return undefined;
}

/** Whether keep's export runs after the confirm (`exportKeep`): not after a
 * failed diff, which stops keep, nor when the diff named no path to push. */
function keepExports(differ: SetupDiffer): boolean {
  if (differ.diff?.ok === false) {
    return false;
  }
  const paths = keepPaths(differ);
  return paths === undefined || paths.length > 0;
}

/** What `setupValues` reads besides the flow's answers. */
export interface SetupValueSources {
  readonly repoRoot: string;
  readonly state: string;
  readonly home: string;
  readonly os: Os;
  readonly config: ConfigV2;
  /** `.user-values.json`, which setup copies into the profile and record. */
  readonly fileValues: Values;
  readonly differ: SetupDiffer;
  readonly suggest: SuggestSources;
  /** The environment a rule's `defaultEnv` reads; `process.env` when absent. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Contract "mksync setup", Values before the summary: every value this run's
 * writes would ask, for the profile and record the flow holds in memory. They
 * are read as they will be written (`.user-values.json` copied in, the store
 * setup writes to), so the import after the confirm, keep's export and the
 * bootstrap's import ask none of them again. `stop` writes the record only, so
 * it asks only the `kept on` and replace questions.
 */
export async function setupValues(
  sources: SetupValueSources,
  choice: SetupValueChoice,
): Promise<SetupValues> {
  const places = placesToAsk(sources.fileValues, choice.profile, choice.record);
  const replaced = await replaceQuestions(sources, choice);
  const held = Object.keys(sources.fileValues);
  const saved = held.length > 0 ? { saved: held } : {};
  if (choice.action === "stop") {
    return { places, questions: replaced, ...saved };
  }
  const moved = moveUserValues(sources.fileValues, {});
  const profile: Profile = {
    ...choice.profile,
    values: { ...moved.profile, ...choice.profile.values },
  };
  const record: MachineRecord = {
    ...choice.record,
    values: { ...moved.machine, ...choice.record.values },
  };
  const env = {
    repoRoot: sources.repoRoot,
    state: sources.state,
    home: sources.home,
    os: sources.os,
    config: sources.config,
    layers: layersOf(stateLocation(sources.state), profile, record),
    options: undefined,
  };
  const imported = await importValueAsks(env, IMPORT, sources.suggest);
  const asked = new Set(imported.map((ask) => ask.placeholder));
  // The export's sources run only for placeholders the import doesn't ask.
  // shortcut: a source both lists name runs once per list.
  const exported =
    choice.action === "keep" && keepExports(sources.differ)
      ? await exportValueAsks(env, (rules) =>
          sources.suggest(rules.filter((rule) => !asked.has(rule.placeholder))),
        )
      : [];
  const fills = [
    ...imported,
    ...exported.filter((ask) => !asked.has(ask.placeholder)),
  ].map(fillQuestion);
  return { places, questions: [...replaced, ...fills], ...saved };
}

/** An import or export value question as setup asks it. */
function fillQuestion(ask: ImportValueAsk): SetupValueQuestion {
  return {
    kind: "fill",
    placeholder: ask.placeholder,
    text: ask.text,
    ...(ask.suggestion !== undefined ? { guess: ask.suggestion } : {}),
  };
}

/**
 * Contract "mksync setup", Values: the answers saved with the record and the
 * profile. A replace answer stays on the machine; any other goes where the
 * placeholder already lives, else where the value table puts it (an unnamed
 * one on the profile), as an import saves a value it asked.
 */
export function placeAnswers(
  answers: readonly SetupValueAnswer[],
  profile: Profile,
  record: MachineRecord,
): { readonly profile: Profile; readonly record: MachineRecord } {
  const machine: Record<string, string> = { ...record.values };
  const shared: Record<string, string> = { ...profile.values };
  for (const answer of answers) {
    const onMachine =
      answer.kind === "replace" ||
      Object.hasOwn(record.values, answer.placeholder) ||
      (!Object.hasOwn(profile.values, answer.placeholder) &&
        placeValue(answer.placeholder) === "machine");
    if (onMachine) {
      machine[answer.placeholder] = answer.value;
    } else {
      shared[answer.placeholder] = answer.value;
    }
  }
  return {
    profile: { ...profile, values: shared },
    record: { ...record, values: machine },
  };
}

/** True for the contract's bad-record line, the one `setup --replace` reads past. */
function isBadRecord(message: string): boolean {
  return message.startsWith(RECORD_ERROR_PREFIX);
}

/**
 * Contract "mksync setup": whether this machine offers the bootstrap, which is
 * built into the program (contract "Settings repo"): Ubuntu, by its
 * os-release. The flow asks about it before the summary and returns the answer.
 */
function bootstrapOffered(os: Os): boolean {
  return isUbuntu(os, process.env);
}

/**
 * Contract "mksync setup": runs the script the flow chose, after the record
 * and profile are written. The script owns the terminal (it may prompt for
 * sudo), so our answer reader is closed first; Ctrl-C still reaches setup. `MKSYNC_SETUP_EXISTING` hands it
 * the fourth answer, which its import step carries out in its usual place;
 * `MKSYNC_SETUP_EXPORTED=1` says setup already ran keep's export, so a script
 * that sees `keep` without it (an older program) still exports itself,
 * before the links, plugins and preview that need the files; setup then ends
 * with the script's exit code. `undefined` when no script runs.
 */
async function runBootstrap(
  repoRoot: string,
  os: Os,
  terminal: SetupTerminal,
  existing: ExistingAction,
  exported: boolean,
): Promise<Result | undefined> {
  if (!bootstrapOffered(os)) {
    return undefined;
  }
  terminal.closeInput();
  const code = await runBuiltInBootstrap(repoRoot, [], {
    ...bootstrapEnv(process.env, process.execPath),
    MKSYNC_SETUP_EXISTING: existing,
    ...(exported ? { MKSYNC_SETUP_EXPORTED: "1" } : {}),
  });
  return { code, stdout: "", stderr: "" };
}

/**
 * The bootstrap's environment: this one, plus `MKSYNC_PROGRAM` naming this
 * binary when it is the installed program. On a fresh machine the installer's
 * bin folder is not on PATH yet, and the clone's launcher needs Bun or Node, so
 * the bootstrap's import and preview run this binary instead.
 */
export function bootstrapEnv(
  env: Readonly<Record<string, string | undefined>>,
  execPath: string,
): Readonly<Record<string, string | undefined>> {
  if (env.MKSYNC_LAUNCHER === "1" || !isInstalledProgram(execPath)) {
    return env;
  }
  return { ...env, MKSYNC_PROGRAM: execPath };
}

/**
 * Contract "mksync setup": both first runs start with the doctor. Its output
 * goes straight to the terminal so it comes before the scan and the questions,
 * and a non-zero code stops setup before anything is asked or written.
 * `undefined` when the doctor is green.
 */
async function doctorFirst(
  repoRoot: string,
  config: ConfigV2,
  os: Os,
  home: string,
  layers: Layers,
): Promise<Result | undefined> {
  const doctor = await executeDoctor({
    repoRoot,
    config,
    os,
    home,
    layers,
    insideSetup: true,
  });
  process.stdout.write(doctor.stdout);
  process.stderr.write(endErrorLines(doctor.stderr));
  return doctor.code === 0 ? undefined : { code: 1, stdout: "", stderr: "" };
}

/**
 * The layers the doctor reads when `setup --replace` reads past a bad local
 * record: no record, so it reports `no machine record` as the flow goes on as
 * if this machine had none. The store's location is for its writes and the
 * doctor never reads it.
 */
function noRecordLayers(state: string): Layers {
  return { location: stateLocation(state) };
}

/**
 * Contract "mksync setup": `--bootstrap` is Ubuntu only. On macOS and Windows
 * it is refused before the doctor asks or prints anything; `undefined` when
 * setup may go on.
 */
export function bootstrapRefusal(
  os: Os,
  command: SetupCommand,
): Result | undefined {
  return command.bootstrap === true && os !== "linux"
    ? failure(BOOTSTRAP_ONLY_UBUNTU)
    : undefined;
}

/** The local record and profiles setup starts from, and the doctor's layers. */
type LocalState =
  | {
      readonly ok: true;
      readonly own: MachineRecord | undefined;
      readonly localProfiles: readonly Profile[];
      readonly doctorLayers: Layers;
    }
  | { readonly ok: false; readonly result: Result };

/**
 * Read this machine's record and profiles and the layers the doctor sees.
 * Contract "The record": `setup --replace` reads past a bad local record and
 * goes on as if this machine had none, so the doctor sees no record either.
 */
function readLocalState(
  state: string,
  repoRoot: string,
  config: ConfigV2,
  command: SetupCommand,
): LocalState {
  const store = readStore(state, repoRoot, config);
  let own: MachineRecord | undefined;
  let localProfiles: readonly Profile[];
  if (store.ok) {
    own = store.value.record;
    localProfiles = store.value.profiles;
  } else if (
    command.replace !== undefined &&
    isBadRecord(store.error.message)
  ) {
    // Contract "The record": `setup --replace` reads past a bad local record
    // and goes on as if this machine had none. The state folder keeps its
    // profiles where the repo store's live, so read them while ignoring the
    // record; a bad profile file still stops.
    const local = readRepoStore(state, config);
    if (!local.ok) {
      return {
        ok: false,
        result: failure(local.error.message, local.error.code),
      };
    }
    localProfiles = local.value.profiles;
  } else {
    return {
      ok: false,
      result: failure(store.error.message, store.error.code),
    };
  }
  // The doctor runs after the store is read, before the scan and any question.
  const layers = loadLayers(state, repoRoot, config);
  let doctorLayers: Layers;
  if (layers.ok) {
    doctorLayers = layers.value;
  } else if (
    command.replace !== undefined &&
    isBadRecord(layers.error.message)
  ) {
    doctorLayers = noRecordLayers(state);
  } else {
    return {
      ok: false,
      result: failure(layers.error.message, layers.error.code),
    };
  }
  return { ok: true, own, localProfiles, doctorLayers };
}

/** What setup's fast-forward reads and runs; `main.ts` gives pull's. */
export interface SetupSync {
  /** On `master` with an `origin` remote. */
  readonly cloneReady: () => Promise<boolean>;
  /** Changed files under the sync paths, not sent yet. */
  readonly unsent: () => Promise<number>;
  readonly fetchAndFastForward: () => Promise<FetchResult>;
  /** `sync-config.json` read again, after a fast-forward changed it. */
  readonly readConfig: () => LoadResult<ConfigV2, ConfigError>;
}

/** What the fast-forward leaves setup with: the config to go on with. */
export type FastForwardOutcome =
  | {
      readonly ok: true;
      readonly config: ConfigV2;
      readonly stdout: string;
      /** The clone moved, so what setup read from it is read again. */
      readonly pulled: boolean;
    }
  | { readonly ok: false; readonly result: Result };

/**
 * Contract "mksync setup", a clone behind origin: on `master` with an origin,
 * fetch and fast-forward as pull does, so the profiles, config and files setup
 * applies are origin's. A clone with changes not sent yet (keep's export from
 * an earlier setup) is left as it is: a fast-forward could refuse or take them
 * over, and setup must still run again before a push. A failed fetch goes on
 * with the clone as it is and says nothing: the import's up-to-date check
 * fetches again and prints its own NOTE. A failed fast-forward stops, nothing
 * written. After a pull the config is read again, and one that needs a newer
 * mksync stops as pull does.
 */
export async function fastForwardFirst(
  sync: SetupSync,
  config: ConfigV2,
): Promise<FastForwardOutcome> {
  const unchanged = { ok: true, config, stdout: "", pulled: false } as const;
  if (!(await sync.cloneReady()) || (await sync.unsent()) > 0) {
    return unchanged;
  }
  const fetched = await sync.fetchAndFastForward();
  if (!fetched.ok) {
    return fetched.offline === true
      ? unchanged
      : { ok: false, result: failure(PULL_FAILED) };
  }
  const pulled = fetched.pulled ?? 0;
  if (pulled === 0) {
    return unchanged;
  }
  const reread = sync.readConfig();
  if (!reread.ok) {
    return {
      ok: false,
      result: {
        code: reread.error.code,
        stdout: pulledCountLine(pulled),
        stderr: `${reread.error.message}\n`,
      },
    };
  }
  return {
    ok: true,
    config: reread.value,
    stdout: pulledCountLine(pulled),
    pulled: true,
  };
}

/** Pull's count line, printed right after the fast-forward. */
function pulledCountLine(count: number): string {
  return `  Pulled ${count} commit(s).\n`;
}

/**
 * Contract "Settings repo": the repo setup makes or clones first. Setup runs
 * against its temp copy, with the terminal the repo steps asked on; the
 * `repo` run step moves the copy to `folder` (and makes a new repo on
 * GitHub), and the later steps run there.
 */
export interface NewRepo {
  readonly review: RepoReview;
  readonly folder: string;
  /** The repo's owner: the clone's, or `<you>` for a new repo. */
  readonly owner: string;
  readonly terminal: SetupTerminal;
  /** The `repo` run step. */
  readonly make: () => Promise<Result>;
}

/**
 * Run `mksync setup` end to end: run the doctor, read the store and the scan,
 * run the flow, write the record and profile with `.user-values.json` and the
 * values the flow asked, run the Ubuntu bootstrap when the flow chose it, then
 * act on the fourth answer (decision 9). After the confirm nothing is asked.
 */
export async function executeSetup(
  repoRoot: string,
  startConfig: ConfigV2,
  os: Os,
  home: string,
  state: string,
  command: SetupCommand,
  executeHere: (command: RunCommand, options?: ExecuteOptions) => Promise<Result>,
  sync: SetupSync,
  newRepo?: NewRepo,
): Promise<Result> {
  // Contract "Settings repo": a new repo's copy moves at the `repo` run step,
  // so every run step after it reads the folder it moved to.
  let root = repoRoot;
  const execute: typeof executeHere =
    newRepo === undefined
      ? executeHere
      : (command, options) => executeHere(command, { ...options, repoRoot: root });
  // Contract "mksync setup": `--bootstrap` is Ubuntu only, refused before the
  // doctor asks or prints anything.
  const refusal = bootstrapRefusal(os, command);
  if (refusal !== undefined) {
    return refusal;
  }
  const before = readLocalState(state, repoRoot, startConfig, command);
  if (!before.ok) {
    return before.result;
  }
  // Contract "Settings repo": a new repo's doctor ran before the repo steps,
  // and its copy is fresh, so there is nothing to fast-forward.
  const stopped =
    newRepo === undefined
      ? await doctorFirst(repoRoot, startConfig, os, home, before.doctorLayers)
      : undefined;
  if (stopped !== undefined) {
    return stopped;
  }
  // Contract "mksync setup", a clone behind origin: after the checks, before
  // the scan. A pull changed the repo, so its config, profiles and layers are
  // read again.
  const forwarded =
    newRepo === undefined
      ? await fastForwardFirst(sync, startConfig)
      : ({ ok: true, config: startConfig, stdout: "", pulled: false } as const);
  if (!forwarded.ok) {
    return forwarded.result;
  }
  process.stdout.write(forwarded.stdout);
  const config = forwarded.config;
  const local = forwarded.pulled
    ? readLocalState(state, repoRoot, config, command)
    : before;
  if (!local.ok) {
    return local.result;
  }
  const { own, localProfiles } = local;
  const origins = await readOrigin(repoRoot);
  const isPrivate = (await readVisibility(origins, process.env)) === "private";
  const repoStore = isPrivate ? readRepoStore(repoRoot, config) : undefined;
  if (repoStore !== undefined && !repoStore.ok) {
    return failure(repoStore.error.message, repoStore.error.code);
  }
  const profiles = repoStore?.value.profiles ?? localProfiles;
  const records = new Map<string, MachineRecord>();
  if (own !== undefined) {
    records.set(own.name, own);
  }
  for (const record of repoStore?.value.records ?? []) {
    records.set(record.name, record);
  }

  const scan = await readScan(process.env, os, home, config);
  const differ = await readDiffer(repoRoot, state, home, execute);
  const fileValues = parseValuesFile(readText(join(repoRoot, VALUES_FILE)));
  const valueSources: SetupValueSources = {
    repoRoot,
    state,
    home,
    os,
    config,
    fileValues,
    differ,
    // Contract "Suggested answers": `setup --yes` runs the sources too, since
    // its `Values:` block shows every guess before anything is written.
    suggest: (rules) => suggestionSources(rules, { repoRoot }),
  };
  // Contract "Settings repo", the owner's GitHub login: known before the
  // summary, which lists it, and a `login` run step only then.
  const loginOwner = await loginOwnerOf(repoRoot, newRepo);
  const terminal = newRepo?.terminal ?? setupTerminal({ cancelOnInterrupt: true });
  // The SIGINT listener and the reader go if the run throws, too.
  let outcome: Awaited<ReturnType<typeof runSetup>>;
  try {
    outcome = await runSetup(
      {
        scan,
        config,
        profiles,
        records: [...records.values()],
        ...(own !== undefined ? { own } : {}),
        isPrivate,
        today: localDate(new Date()),
        flags: command,
        differ,
        bootstrapOffered: bootstrapOffered(os),
        linkedFolders: (profile, record) =>
          readLinkedFolders(home, os, config, profile, record),
        foundLinked: readFoundLinkedPaths(home, os, config),
        linkedKey: (path) => linkedFolderKey(path, home),
        values: (choice) => setupValues(valueSources, choice),
        ...terminalChoice(process.env),
        ...(newRepo === undefined ? {} : { repo: newRepo.review }),
        ...(loginOwner === undefined ? {} : { loginOwner }),
      },
      terminal.io,
    );
  } catch (error) {
    terminal.close();
    throw error;
  }
  if (!outcome.ok) {
    terminal.close();
    if ("declined" in outcome) {
      return { code: 0, stdout: `${outcome.stopLine}\n`, stderr: "" };
    }
    if ("cancelled" in outcome) {
      return {
        code: CANCELLED_CODE,
        stdout: `${CANCELLED_LINE}\n`,
        stderr: "",
      };
    }
    return failure(outcome.message, outcome.code);
  }

  // The confirm was answered yes, so the record and the profile are written
  // with every value the flow asked before the summary, placed by the value
  // table, before keep's export, the import and the bootstrap run: none of
  // them asks again. `runBootstrap` closes the reader before the script gets
  // the terminal.
  try {
    const moved = moveUserValues(fileValues, outcome.places);
    const { profile, record } = placeAnswers(
      outcome.values,
      {
        ...outcome.profile,
        values: { ...moved.profile, ...outcome.profile.values },
      },
      {
        ...outcome.record,
        values: { ...moved.machine, ...outcome.record.values },
      },
    );
    const bootstraps = outcome.bootstrap && bootstrapOffered(os);
    const pushes =
      outcome.action === "keep" &&
      (differ.diff?.ok === false || keepExports(differ));
    const options: ExecuteOptions = { terminal };
    // Contract "Then": only a confirm's yes reaches here. A chosen bootstrap
    // acts on question 4 itself and ends setup with its exit code; otherwise
    // setup acts on it.
    const steps: RunStep[] = [
      ...(newRepo === undefined
        ? []
        : [
            {
              name: "repo",
              run: async () => {
                const made = await newRepo.make();
                if (made.code === 0) {
                  root = newRepo.folder;
                }
                return made;
              },
            } satisfies RunStep,
          ]),
      {
        name: "profile",
        run: async () =>
          writeStep(() => {
            writeProfile(state, profile);
          }, `cannot write the profile ${profile.name}`),
      },
      {
        name: "record",
        run: async () =>
          writeStep(() => {
            writeRecord(state, record);
          }, "cannot write the machine record"),
      },
      ...(loginOwner === undefined
        ? []
        : [
            {
              name: "login",
              run: () => writeOwnerLogin(root, loginOwner),
            } satisfies RunStep,
          ]),
      ...(pushes
        ? [
            {
              name: "push",
              run: async () => {
                const exported =
                  (await exportKeep(execute, options, differ, command.yes === true)) ??
                  NO_OUTPUT;
                if (exported.code !== 0) {
                  return exported;
                }
                const pushed: Result = {
                  code: 0,
                  stdout: `${exported.stdout}${afterKeepLine(exported.stdout)}`,
                  stderr: exported.stderr,
                };
                if (!bootstraps) {
                  return pushed;
                }
                // Hotfix decision 2: the script inherits stdout, so the
                // export's output and the Pushed line go out first.
                process.stdout.write(pushed.stdout);
                process.stderr.write(endErrorLines(pushed.stderr));
                return NO_OUTPUT;
              },
            } satisfies RunStep,
          ]
        : []),
      ...(outcome.action !== "stop" && !bootstraps
        ? [
            {
              name: "import",
              run: () =>
                execute(
                  IMPORT,
                  setupImportOptions(
                    differ,
                    outcome.action === "keep",
                    options,
                  ),
                ),
            } satisfies RunStep,
          ]
        : []),
      ...(bootstraps
        ? [
            {
              name: "bootstrap",
              run: async () =>
                (await runBootstrap(
                  root,
                  os,
                  terminal,
                  outcome.action,
                  outcome.action === "keep",
                )) ?? NO_OUTPUT,
            } satisfies RunStep,
          ]
        : []),
    ];
    const ran = await runRunSteps(steps, terminal.io.signal);
    const ended =
      outcome.action === "stop" && !bootstraps && ran.code === 0
        ? {
            ...ran,
            stdout: `${ran.stdout}Stopped: the record is written, no file was changed.\n`,
          }
        : ran;
    return withDoneLine(
      ended,
      doneLine(outcome.action, outcome.record.pullOnly),
    );
  } finally {
    terminal.close();
  }
}

/**
 * Contract "Settings repo", the owner's GitHub login: the owner git will sign
 * in as, when the repo reaches github.com over HTTPS (a new repo, with no
 * origin yet, will) and gh holds a token for its owner; else `undefined`.
 */
async function loginOwnerOf(
  repoRoot: string,
  newRepo: NewRepo | undefined,
): Promise<string | undefined> {
  const url = await originUrl(repoRoot);
  if (url !== undefined && !isHttpsGitHub(url)) {
    return undefined;
  }
  const owner =
    newRepo?.owner ?? (url === undefined ? undefined : await originOwner(repoRoot));
  return owner !== undefined && (await ownerToken(owner)) !== undefined ? owner : undefined;
}

/** A run step with no output. */
const NO_OUTPUT: Result = { code: 0, stdout: "", stderr: "" };

/** Contract "Cancel and interrupt": the run steps after the confirm, in
 * order. */
export type RunStepName =
  "repo" | "profile" | "record" | "login" | "push" | "import" | "bootstrap";

/** One run step: its result, with empty output for output the terminal
 * already got. */
export interface RunStep {
  readonly name: RunStepName;
  run(): Promise<Result>;
}

/** Writes the profile or the record; a refused symlink keeps its own line. */
function writeStep(write: () => void, what: string): Result {
  try {
    write();
    return NO_OUTPUT;
  } catch (error) {
    if (error instanceof SymlinkRefusal) {
      return failure(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(`ERROR: ${what}: ${message}`);
  }
}

/** A list of step names for the run lines, `none` when empty. */
function stepNames(steps: readonly RunStep[]): string {
  return steps.length === 0 ? NONE : steps.map((step) => step.name).join(", ");
}

const NONE = "none";

/**
 * Contract "Cancel and interrupt": runs `steps` in order and joins their
 * output. A step always ends; with `signal` aborted after it, nothing more
 * starts and the run stops with `Interrupted during <step>; not started:
 * <steps>.`, exit 130. A failing step keeps its result, with `Done: <steps>.
 * Not started: <steps>.` added to stderr.
 */
export async function runRunSteps(
  steps: readonly RunStep[],
  signal: AbortSignal | undefined,
): Promise<Result> {
  let stdout = "";
  let stderr = "";
  for (const [index, step] of steps.entries()) {
    const result = await step.run();
    stdout += result.stdout;
    stderr += result.stderr;
    const notStarted = stepNames(steps.slice(index + 1));
    // `profile` and `record` write synchronously, so a Ctrl-C during them is
    // still queued: one turn of the event loop lets it abort the signal
    // before it is read, so the next step doesn't start.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (signal?.aborted === true) {
      return {
        code: CANCELLED_CODE,
        stdout: `${stdout}Interrupted during ${step.name}; not started: ${notStarted}.\n`,
        stderr,
      };
    }
    if (result.code !== 0) {
      return {
        code: result.code,
        stdout,
        stderr: `${stderr}Done: ${stepNames(steps.slice(0, index))}. Not started: ${notStarted}.\n`,
      };
    }
  }
  return { code: 0, stdout, stderr };
}

/**
 * Contract "mksync setup", after the run: the last line, by answer 4 and the
 * machine's mode.
 */
export function doneLine(action: ExistingAction, pullOnly: boolean): string {
  if (action === "stop") {
    return "Done. Your files were left as they are; mksync diff shows what differs.";
  }
  return pullOnly
    ? "Done. Next: mksync status any time; mksync pull to take new settings."
    : "Done. Next: mksync status any time; mksync push after you change a setting.";
}

/**
 * Contract "mksync setup", after the run: a run that exits 0 ends with `line`
 * after exactly one blank line. Output that already ends with a blank line
 * (the import's summary) gets none added; output the terminal already got
 * (the bootstrap's) leaves `stdout` empty, so the blank line is written here.
 * Any other exit code comes back unchanged.
 */
export function withDoneLine(result: Result, line: string): Result {
  if (result.code !== 0) {
    return result;
  }
  const gap = result.stdout.endsWith("\n\n") ? "" : "\n";
  return { ...result, stdout: `${result.stdout}${gap}${line}\n` };
}

/** Contract "Then": keep after a failed diff stops with this line. */
const KEEP_UNKNOWN =
  "ERROR: could not tell which side is newer; run mksync diff to see why, then run setup again.";

/**
 * Hotfix decision 1 (docs/plan-setup-hotfix.md): keep exports only this machine's own changes. With a diff that
 * ran, they are the paths its `OUT`, `BOTH` and `?` lines name (without a sync
 * point the diff reads the repo's history, so `IN` files stay out); `undefined`
 * means export everything, when no diff ran. A label outside `dotfiles/` isn't a repo path `export --only` takes
 * (contract "Picking files"), so it falls back to the whole export too.
 */
function keepPaths(differ: SetupDiffer): readonly string[] | undefined {
  if (differ.diff?.ok !== true) {
    return undefined;
  }
  const paths = blockedPaths(differ.diff.blocked);
  return paths.every((path) => path.startsWith("dotfiles/"))
    ? paths
    : undefined;
}

/**
 * Hotfix decision 1 (docs/plan-setup-hotfix.md): keep's export. With a diff
 * that ran and only this machine's changes, it exports those paths, with or
 * without a sync point. A failed diff stops keep with exit 1. An empty path list means there is nothing to push, so
 * `undefined` comes back and no export runs (and no `Pushed into` line prints).
 * Setup's own keep and the bootstrap's share this one rule. The diff reads an
 * entry's repo path from the sync point's tree and the export from today's, so
 * a layer added since can make `--only` refuse a path; then the whole export
 * runs, as before the hotfix, rather than failing keep. `yes` is setup's
 * `--yes`: the export then takes each suggestion without asking (contract "No
 * terminal": `--yes` never meets a question).
 */
export async function exportKeep(
  execute: (command: RunCommand, options?: ExecuteOptions) => Promise<Result>,
  options: ExecuteOptions,
  differ: SetupDiffer,
  yes = false,
): Promise<Result | undefined> {
  if (differ.diff?.ok === false) {
    // A whole export would write this machine's old copy over each `IN` file.
    return failure(KEEP_UNKNOWN);
  }
  const paths = keepPaths(differ);
  if (paths !== undefined && paths.length === 0) {
    return undefined;
  }
  const exportCommand = (only: readonly string[]): RunCommand => ({
    kind: "run",
    command: "export",
    force: false,
    preview: false,
    check: false,
    resetValues: false,
    yes,
    only,
  });
  const exported = await execute(exportCommand(paths ?? []), options);
  if (
    paths !== undefined &&
    exported.code !== 0 &&
    NOT_SYNCED_LINE.test(`${exported.stdout}${exported.stderr}`)
  ) {
    return execute(exportCommand([]), options);
  }
  return exported;
}
