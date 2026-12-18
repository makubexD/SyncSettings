/**
 * The wizard's step engine: it walks a table of steps over a state, asking
 * each step a flag or `--yes` doesn't answer through a `Prompter`, and keeps
 * the history that back and "change an answer" need. Pure: no I/O, no timers;
 * the prompter does all the printing and reading.
 */

/** How a step is answered: a numbered choice, free text, y/n or a value. */
export type StepKind = "choice" | "text" | "yesno" | "value";

/** One numbered choice, as the terminal adapter lists it. */
export interface Choice {
  readonly label: string;
  readonly hint?: string;
  /** What picking this choice by its number answers, when not the number
   * itself: a terminal-only choice for an answer the plain list doesn't hold
   * (the suggested new profile). */
  readonly answer?: string;
}

/** What a step asks, for the prompter to render. */
export interface Question {
  /** The plain prompt, exact bytes: the plain adapter prints only this. */
  readonly asks: string;
  /** The terminal's short name for the step. */
  readonly title: string;
  /** One line the terminal adapter shows under the question; never empty. */
  readonly hint: string;
  readonly choices?: readonly Choice[];
  readonly suggestion?: string;
  /** Steps of one group end together (the plain adapter's blank line). */
  readonly group: string;
  /** The row's kind; the engine sets it from the row when it asks. */
  readonly kind?: StepKind;
}

/** A step's result: the next state, or a stop the caller turns into an
 * outcome. A stop ends the open group, unless `keepGroup` says its line stays
 * open (a contract stop that prints no blank line after the prompt). */
export type Next<S, X> =
  { readonly next: S } | { readonly stop: X; readonly keepGroup?: true };

/** A typed answer's result: as `Next`, or a retry line and the same question. */
export type Read<S, X> = Next<S, X> | { readonly retry: string };

/** One row of the table. */
export interface Step<S, X> {
  readonly id: string;
  readonly kind: StepKind;
  /** The flag that answers this step without asking. */
  readonly flag: string;
  question(state: S): Question;
  /** A line printed before the step; `asking` is false when it is answered
   * without asking. */
  before?(state: S, asking: boolean): string | undefined;
  /** The answer without asking (a flag, `--yes`, a replaced record), or
   * `undefined` to ask. Pure: the engine also calls it to count steps. */
  given(state: S): Next<S, X> | undefined;
  read(text: string, state: S): Read<S, X>;
  /** End of input at this step. */
  atEnd(state: S): Next<S, X>;
}

/** The steps still askable for the answers so far, in order; worked out
 * again after every answer. */
export type Table<S, X> = (state: S) => Promise<readonly Step<S, X>[]>;

/** What the prompter got. An empty line is an `answer` with `""`. */
export type Reply =
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "back" }
  | { readonly kind: "end" };

/** Where a question stands, for the terminal's counter and back hint. */
export interface Place {
  /** 1-based: the steps asked before this one, plus one. */
  readonly index: number;
  /** `index` plus the steps still to ask after this one. */
  readonly total: number;
  readonly canGoBack: boolean;
  /** The answer this step had before back or a change. */
  readonly previous?: string;
}

/** The adapter port: plain lines or the terminal rendering. */
export interface Prompter {
  ask(question: Question, place: Place): Promise<Reply>;
  retry(line: string): void;
  endGroup(group: string): void;
  note(line: string): void;
}

/** An asked step: its answer text and the state before it, for back and
 * "change an answer". */
export interface AskedStep<S> {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  /** The typed text; `""` for an empty answer or end of input. */
  readonly text: string;
  readonly before: S;
  /** The ids handled before this step (asked or given). */
  readonly doneBefore: ReadonlySet<string>;
}

export type StepsResult<S, X> =
  | {
      readonly kind: "done";
      readonly state: S;
      readonly asked: readonly AskedStep<S>[];
    }
  | { readonly kind: "stop"; readonly stop: X }
  | { readonly kind: "cancel" };

interface Walk<S> {
  readonly state: S;
  readonly history: readonly AskedStep<S>[];
  readonly done: ReadonlySet<string>;
}

function isStop<S, X>(
  result: Next<S, X> | Read<S, X>,
): result is { readonly stop: X; readonly keepGroup?: true } {
  return "stop" in result;
}

/**
 * Walks the table from `start`. `remembered` answers (by step id) are applied
 * without asking while their step's `read` takes them; `previous` shows a
 * step's old answer when it is asked.
 */
async function walk<S, X>(
  table: Table<S, X>,
  start: Walk<S>,
  prompter: Prompter,
  signal: AbortSignal | undefined,
  remembered: ReadonlyMap<string, string>,
  previousOf: ReadonlyMap<string, string>,
): Promise<StepsResult<S, X>> {
  let state = start.state;
  const history: AskedStep<S>[] = [...start.history];
  let done = new Set(start.done);
  const previous = new Map(previousOf);
  let group: string | undefined;
  let groupAsked = false;
  // A function, so a check after an `await` reads the signal again.
  const cancelled = (): boolean => signal?.aborted === true;
  const stopWith = (result: {
    readonly stop: X;
    readonly keepGroup?: true;
  }): StepsResult<S, X> => {
    if (result.keepGroup !== true) {
      closeGroup();
    }
    return { kind: "stop", stop: result.stop };
  };
  const closeGroup = (): void => {
    if (group !== undefined && groupAsked) {
      prompter.endGroup(group);
    }
    groupAsked = false;
  };

  for (;;) {
    const rows = await table(state);
    const pending = rows.filter((row) => !done.has(row.id));
    const row = pending[0];
    if (row === undefined) {
      closeGroup();
      return { kind: "done", state, asked: history };
    }
    const question = row.question(state);
    if (question.group !== group) {
      closeGroup();
      group = question.group;
    }
    const given = row.given(state);
    if (given !== undefined) {
      const line = row.before?.(state, false);
      if (line !== undefined) {
        prompter.note(line);
      }
      if (isStop(given)) {
        return stopWith(given);
      }
      done.add(row.id);
      state = given.next;
      continue;
    }

    const entry = {
      id: row.id,
      title: question.title,
      group: question.group,
      before: state,
      doneBefore: new Set(done),
    };
    // A remembered answer is reused only when its check still takes it; one
    // that now retries or stops (keep after a change to pull-only) is asked.
    const kept = remembered.get(row.id);
    if (kept !== undefined) {
      const read = row.read(kept, state);
      if (!("retry" in read) && !isStop(read)) {
        groupAsked = true;
        history.push({ ...entry, text: kept });
        done.add(row.id);
        state = read.next;
        continue;
      }
    }

    const line = row.before?.(state, true);
    if (line !== undefined) {
      prompter.note(line);
    }
    groupAsked = true;
    const later = pending
      .slice(1)
      .filter((other) => other.given(state) === undefined).length;
    // The last answer is offered as the default only while its check still
    // takes it, for the same reason.
    const lastText = previous.get(row.id);
    const lastRead =
      lastText === undefined ? undefined : row.read(lastText, state);
    const shown =
      lastRead === undefined || "retry" in lastRead || isStop(lastRead)
        ? undefined
        : lastText;
    const place: Place = {
      index: history.length + 1,
      total: history.length + 1 + later,
      canGoBack: history.length > 0,
      ...(shown === undefined ? {} : { previous: shown }),
    };
    let next: Next<S, X> | undefined;
    let text = "";
    let back = false;
    while (next === undefined && !back) {
      if (cancelled()) {
        return { kind: "cancel" };
      }
      const reply = await prompter.ask({ ...question, kind: row.kind }, place);
      if (reply.kind === "back") {
        back = true;
      } else if (reply.kind === "end") {
        if (cancelled()) {
          return { kind: "cancel" };
        }
        next = row.atEnd(state);
      } else {
        const read = row.read(reply.text, state);
        if ("retry" in read) {
          prompter.retry(read.retry);
        } else {
          next = read;
          text = reply.text;
        }
      }
    }
    if (back) {
      const last = history.pop();
      if (last !== undefined) {
        state = last.before;
        done = new Set(last.doneBefore);
        previous.set(last.id, last.text);
        group = last.group;
        // Its row was asked, so its group is open again: moving on ends it
        // once, not a second time from the group the back left.
        groupAsked = true;
      }
      continue;
    }
    if (next === undefined) {
      continue;
    }
    if (isStop(next)) {
      return stopWith(next);
    }
    history.push({ ...entry, text });
    done.add(row.id);
    state = next.next;
  }
}

/** Runs the table from `initial` until every row is handled, a row stops,
 * or end of input comes with `signal` aborted (Ctrl-C). */
export function runSteps<S, X>(
  table: Table<S, X>,
  initial: S,
  prompter: Prompter,
  signal?: AbortSignal,
): Promise<StepsResult<S, X>> {
  return walk(
    table,
    { state: initial, history: [], done: new Set() },
    prompter,
    signal,
    new Map(),
    new Map(),
  );
}

/**
 * "Change an answer": goes back to the state before step `id`, asks it again
 * (its old answer shown), then walks on: a later row still in the table takes
 * its remembered answer without asking when its `read` still takes it, a new
 * row is asked, and a dropped row's answer is forgotten. An `id` that wasn't
 * asked returns `done` unchanged.
 */
export function changeAnswer<S, X>(
  table: Table<S, X>,
  done: { readonly state: S; readonly asked: readonly AskedStep<S>[] },
  id: string,
  prompter: Prompter,
  signal?: AbortSignal,
): Promise<StepsResult<S, X>> {
  const at = done.asked.findIndex((step) => step.id === id);
  const target = done.asked[at];
  if (target === undefined) {
    return Promise.resolve({ kind: "done", ...done });
  }
  const remembered = new Map(
    done.asked.slice(at + 1).map((step) => [step.id, step.text]),
  );
  return walk(
    table,
    {
      state: target.before,
      history: done.asked.slice(0, at),
      done: target.doneBefore,
    },
    prompter,
    signal,
    remembered,
    new Map([[target.id, target.text]]),
  );
}
