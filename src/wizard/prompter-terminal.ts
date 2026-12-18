/**
 * The terminal adapter: the plain prompts' words with layout, for a run where
 * stdin and stdout are both terminals (docs/plan-friendly-3.md Decided 1, 4,
 * 7 and 11). A section heading, `Step <n> of <total>: <title>`, one choice
 * per line with the suggestion marked, the hint dimmed, and `<` for back.
 * Colour never carries meaning alone: every painted word also reads plain.
 */
import { checkValue } from "../cli/setup-checks.ts";
import { escapeControl, trimAnswer } from "../core/answer.ts";
import type { AskedStep, Choice, Prompter, Question, Reply } from "./engine.ts";
import type { SetupIo } from "./setup.ts";
import { paint } from "./style.ts";

/** What the terminal may use: colour on stdout, and UTF-8 symbols. */
export interface TerminalStyle {
  readonly colour: boolean;
  readonly unicode: boolean;
}

/** A typed `<` asks for the previous step. */
const BACK = "<";
const BACK_HINT = "(< goes back)";
const VALUE_NEEDED = "A value is needed here.";
/** The first section; `Checking this machine` and `Review` are the caller's. */
const ANSWERS_SECTION = "Your answers";

/** A plain prompt's leading `n/m ` counter: the step line replaces it. */
const COUNTER = /^\d+\/\d+\s+/;
/** A plain prompt's trailing `[default]`, shown again on the answer line. */
const DEFAULT = /\s*\[([^\]]*)\]\s*$/;
/** A typed list number. */
const NUMBER = /^\d+$/;
/** Where a plain prompt's inline choice list starts. */
const INLINE_CHOICES = /\s+1\)\s/;

/** The heading of a section: a rule, the bold title, a rule. */
export function heading(style: TerminalStyle, title: string): string {
  const rule = style.unicode ? "──" : "--";
  return `\n${rule} ${paint(style.colour, "bold", title)} ${rule}\n`;
}

/** The plain prompt's words alone: no counter, no inline choice list, no
 * `[default]`. */
function questionText(question: Question): string {
  const bare = question.asks.trim().replace(DEFAULT, "").replace(COUNTER, "");
  if (question.choices === undefined) {
    return bare;
  }
  const at = bare.search(INLINE_CHOICES);
  return at === -1 ? bare : bare.slice(0, at);
}

/** The `[default]` the plain prompt ends with, if any. */
function defaultOf(question: Question): string | undefined {
  return DEFAULT.exec(question.asks.trimEnd())?.[1];
}

/** One choice per line; the suggestion marked by a pointer, not by colour. */
function choiceLines(
  style: TerminalStyle,
  choices: readonly Choice[],
  suggestion: string | undefined,
): string {
  const pointer = style.unicode ? "›" : ">";
  return choices
    .map((choice, index) => {
      const number = String(index + 1);
      const marked =
        number === suggestion ||
        (choice.answer !== undefined && choice.answer === suggestion);
      const mark = marked ? pointer : " ";
      const hint =
        choice.hint === undefined
          ? ""
          : `   ${paint(style.colour, "dim", choice.hint)}`;
      return `${mark} ${number}) ${choice.label}${hint}\n`;
    })
    .join("");
}

/** A typed number picks its choice; a choice that answers with something
 * else than its number (`Choice.answer`) answers with that. */
function answerOf(question: Question, text: string): string {
  if (!/^[0-9]+$/.test(text)) {
    return text;
  }
  return question.choices?.[Number(text) - 1]?.answer ?? text;
}

/** The answer line: the step's last answer in brackets after back or a
 * change (Decided 4), else the plain prompt's default, if it had one. */
function answerPrompt(
  question: Question,
  previous: string | undefined,
): string {
  const shown = previous ?? defaultOf(question);
  return shown === undefined
    ? "Answer: "
    : `Answer [${escapeControl(shown)}]: `;
}

/**
 * Whether `<` goes back at this question: there is a step to go back to, and
 * on a `value` row the value check refuses `<`, so a value that may be `<` is
 * kept. The back hint is shown exactly when this holds.
 */
function backAllowed(
  question: Question,
  canGoBack: boolean,
  valueCheck: (value: string) => string | undefined,
): boolean {
  if (!canGoBack) {
    return false;
  }
  return question.kind !== "value" || valueCheck(BACK) !== undefined;
}

/**
 * The terminal prompter. `valueCheck` is `--value`'s check (contract
 * "mksync setup", Answers), the one a `value` row's `<` is tried against.
 */
export function terminalPrompter(
  io: SetupIo,
  style: TerminalStyle,
  valueCheck: (value: string) => string | undefined = checkValue,
): Prompter {
  let started = false;
  return {
    ask: async (question, place): Promise<Reply> => {
      if (!started) {
        io.write(heading(style, ANSWERS_SECTION));
        started = true;
      }
      // An empty last answer took the suggestion, so it shows that again.
      const previous = place.previous === "" ? undefined : place.previous;
      const canGoBack = backAllowed(question, place.canGoBack, valueCheck);
      const hint = canGoBack
        ? `${question.hint} ${BACK_HINT}`
        : question.hint;
      io.write(
        `\n${paint(style.colour, "bold", `Step ${place.index} of ${place.total}: ${escapeControl(question.title)}`)}\n` +
          `${questionText(question)}\n` +
          (question.choices === undefined
            ? ""
            : choiceLines(
                style,
                question.choices,
                previous ?? question.suggestion,
              )) +
          `${paint(style.colour, "dim", hint)}\n`,
      );
      for (;;) {
        io.write(answerPrompt(question, previous));
        const line = await io.readLine();
        if (line === undefined) {
          return { kind: "end" };
        }
        const typed = trimAnswer(line);
        // Decided 4: Enter after back or a change keeps the last answer.
        const text = typed === "" && previous !== undefined ? previous : typed;
        if (text === BACK && canGoBack) {
          return { kind: "back" };
        }
        if (
          text === "" &&
          question.kind === "value" &&
          question.suggestion === undefined
        ) {
          io.write(`${paint(style.colour, "yellow", VALUE_NEEDED)}\n`);
          continue;
        }
        return { kind: "answer", text: answerOf(question, text) };
      }
    },
    retry: (line) => {
      io.write(`${paint(style.colour, "yellow", line.trim())}\n`);
    },
    endGroup: () => {
      // Each step starts with its own blank line, so a group needs none.
    },
    note: (line) => {
      io.write(`${line}\n`);
    },
  };
}

/** The review menu's answers (Decided 7). */
export type ReviewChoice = "run" | "back" | "change" | "dont-run";

const REVIEW_CHOICES: readonly ReviewChoice[] = [
  "run",
  "back",
  "change",
  "dont-run",
];
const REVIEW_LABELS = ["Run", "Back", "Change an answer", "Don't run"];
/** After a guard block or the replace list the default is `Don't run`. */
const GUARDED_DEFAULT = 4;
const REVIEW_RETRY = `Pick 1 to ${REVIEW_CHOICES.length}.`;

/**
 * Decided 7: `1) Run  2) Back  3) Change an answer  4) Don't run`, default
 * `1`, or `4` when `guarded` (a guard block or the replace list). `end` at
 * end of input; the caller reads that as today's no.
 */
export async function reviewMenu(
  io: SetupIo,
  style: TerminalStyle,
  guarded: boolean,
): Promise<ReviewChoice | "end"> {
  const suggestion = guarded ? GUARDED_DEFAULT : 1;
  io.write(
    choiceLines(
      style,
      REVIEW_LABELS.map((label) => ({ label })),
      String(suggestion),
    ),
  );
  for (;;) {
    io.write(`Answer [${suggestion}]: `);
    const line = await io.readLine();
    if (line === undefined) {
      return "end";
    }
    const text = trimAnswer(line);
    const picked =
      text === "" ? suggestion : NUMBER.test(text) ? Number(text) : 0;
    const choice = REVIEW_CHOICES[picked - 1];
    if (choice !== undefined) {
      return choice;
    }
    io.write(`${paint(style.colour, "yellow", REVIEW_RETRY)}\n`);
  }
}

/** How an empty answer (the suggestion, or nothing for an optional one)
 * shows in the change list. */
const EMPTY_ANSWER = "(Enter)";
const CHANGE_QUESTION = "Which answer? Enter or < goes back to the review.";

/**
 * Change an answer's list: `  <n>) <title>: <answer>` for each asked step.
 * The picked step's index, `undefined` for an empty answer or `<` (back to
 * the review), or `end` at end of input.
 */
export async function changeList(
  io: SetupIo,
  style: TerminalStyle,
  asked: readonly Pick<AskedStep<unknown>, "title" | "text">[],
): Promise<number | undefined | "end"> {
  io.write(
    "\n" +
      asked
        .map(
          (step, index) =>
            `  ${index + 1}) ${escapeControl(step.title)}: ${step.text === "" ? EMPTY_ANSWER : escapeControl(step.text)}\n`,
        )
        .join("") +
      `${paint(style.colour, "dim", CHANGE_QUESTION)}\n`,
  );
  for (;;) {
    io.write(`Answer: `);
    const line = await io.readLine();
    if (line === undefined) {
      return "end";
    }
    const text = trimAnswer(line);
    if (text === "" || text === BACK) {
      return undefined;
    }
    const picked = NUMBER.test(text) ? Number(text) : 0;
    if (picked >= 1 && picked <= asked.length) {
      return picked - 1;
    }
    io.write(
      `${paint(style.colour, "yellow", `Pick 1 to ${asked.length}.`)}\n`,
    );
  }
}
