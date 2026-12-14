import { isYes } from "../core/machine/retire.ts";
import type {
  NewSettingChoice,
  NewSettingQuestion,
} from "../core/plan/newsettings.ts";
import type { SetupIo } from "../wizard/setup.ts";

/** The settings section a question sits under: one line per new setting, the
 * indent that reaches its kind column, and the block numbers the question
 * answers for (more than one when a path's items share it). */
export interface SettingsBlock {
  readonly settings: readonly string[];
  readonly indent: string;
  readonly numbers?: readonly number[];
}

/** The contract's line for an answer that isn't one of the choices. */
const PICK_ONE = "Pick 1 to 4.\n";

/** The numbers a shared question names: `2 and 3`, `2, 3 and 4`. */
function numbersWords(numbers: readonly number[]): string {
  const words = numbers.map(String);
  const last = words.pop();
  return words.length === 0 ? `${last}` : `${words.join(", ")} and ${last}`;
}

/** The question as `export` prints it, one space after and no newline
 * (contract "New settings (program only)"): a question shared by several
 * settings names their numbers. */
function promptOf(
  question: NewSettingQuestion,
  numbers: readonly number[],
): string {
  const picks = question.choices
    .map((choice) => `${choice.number}) ${choice.words}`)
    .join("  ");
  const subject =
    numbers.length > 1
      ? `Where do ${numbersWords(numbers)} go?`
      : "Where does it go?";
  return `${subject} ${picks} [${question.suggestion.number}] `;
}

/** Contract "New settings (program only)", Asking: the confirm a choice wider
 * (numbered lower) than the suggestion asks before it is taken. */
function widerConfirm(
  question: NewSettingQuestion,
  choice: NewSettingChoice,
): string {
  return `That's wider than the suggestion (${question.suggestion.words}). Send it to ${choice.words}? [y/N] `;
}

/** The choice an answer names, or `undefined` when it names none. */
function choiceOf(
  question: NewSettingQuestion,
  answer: string,
): NewSettingChoice | undefined {
  return question.choices.find(
    (choice) => String(choice.number) === answer,
  );
}

/**
 * Ask one setting's question until it gets an answer: an empty answer or end of
 * input takes the suggestion, a number picks its choice, and anything else
 * prints `Pick 1 to 4.` and asks again. A choice wider than the suggestion is
 * taken only on a yes to its confirm; anything else asks the question again.
 */
async function askOne(
  io: SetupIo,
  indent: string,
  prompt: string,
  question: NewSettingQuestion,
): Promise<NewSettingChoice> {
  for (;;) {
    io.write(`${indent}${prompt}`);
    const answer = (await io.readLine())?.trim() ?? "";
    if (answer === "") {
      return question.suggestion;
    }
    const choice = choiceOf(question, answer);
    if (choice === undefined) {
      io.write(PICK_ONE);
      continue;
    }
    if (choice.number >= question.suggestion.number) {
      return choice;
    }
    io.write(`${indent}${widerConfirm(question, choice)}`);
    if (isYes(await io.readLine())) {
      return choice;
    }
  }
}

/**
 * Contract "New settings (program only)", Asking: print each new setting's
 * numbered line, then its question, and read one choice per setting. The
 * terminal's writes are not buffered, so the question shows before its answer
 * is read.
 */
export async function askNewSettings(
  io: SetupIo,
  grouped: SettingsBlock,
  question: NewSettingQuestion,
): Promise<readonly NewSettingChoice[]> {
  const prompt = promptOf(question, grouped.numbers ?? []);
  const choices: NewSettingChoice[] = [];
  for (const line of grouped.settings) {
    io.write(`${line}\n`);
    choices.push(await askOne(io, grouped.indent, prompt, question));
  }
  return choices;
}
