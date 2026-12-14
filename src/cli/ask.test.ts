import { describe, expect, test } from "bun:test";
import { newSettingChoices } from "../core/plan/newsettings.ts";
import type { NewSettingQuestion } from "../core/plan/newsettings.ts";
import { askNewSettings } from "./ask.ts";

/** The work profile's question, which a record always has. */
function workQuestion(): NewSettingQuestion {
  const question = newSettingChoices({ profile: "work-1" }, "linux");
  if (question === undefined) {
    throw new Error("a record always has a question");
  }
  return question;
}

const QUESTION = workQuestion();

const INDENT = "     ";

const SETTING = '  2  +  parity  settings.json  delta[]: "new item"';

const SECOND_SETTING = "  3  +  parity  settings.json  newKey: true";

const PROMPT =
  "Where does it go? 1) all machines  2) Linux machines  3) profile work-1  4) this machine [3] ";

const WIDER_CONFIRM =
  "That's wider than the suggestion (profile work-1). Send it to Linux machines? [y/N] ";

/** A scripted terminal: answers in order, then end of input. */
async function ask(
  answers: readonly string[],
  settings: readonly string[] = [SETTING],
  numbers?: readonly number[],
): Promise<{ choices: readonly number[]; output: string }> {
  let output = "";
  const queue = [...answers];
  const choices = await askNewSettings(
    {
      write: (text) => {
        output += text;
      },
      readLine: async () => queue.shift(),
    },
    numbers === undefined
      ? { settings, indent: INDENT }
      : { settings, indent: INDENT, numbers },
    QUESTION,
  );
  return { choices: choices.map((choice) => choice.number), output };
}

describe("askNewSettings", () => {
  test("should take the answer a number names", async () => {
    // Arrange / Act
    const { choices, output } = await ask(["4"]);

    // Assert
    expect(choices).toEqual([4]);
    expect(output).toBe(`${SETTING}\n${INDENT}${PROMPT}`);
  });

  test("should take the suggestion for an empty answer", async () => {
    // Arrange / Act
    const { choices } = await ask([""]);

    // Assert
    expect(choices).toEqual([3]);
  });

  test("should take the suggestion at end of input", async () => {
    // Arrange / Act
    const { choices } = await ask([]);

    // Assert
    expect(choices).toEqual([3]);
  });

  test("should print Pick 1 to 4. and ask again after a bad answer", async () => {
    // Arrange / Act
    const { choices, output } = await ask(["9", "4"]);

    // Assert
    expect(choices).toEqual([4]);
    expect(output).toBe(
      `${SETTING}\n${INDENT}${PROMPT}Pick 1 to 4.\n${INDENT}${PROMPT}`,
    );
  });

  test("should return one choice per setting", async () => {
    // Arrange / Act
    const { choices, output } = await ask(
      ["3", "4"],
      [SETTING, SECOND_SETTING],
    );

    // Assert
    expect(choices).toEqual([3, 4]);
    expect(output).toBe(
      `${SETTING}\n${INDENT}${PROMPT}${SECOND_SETTING}\n${INDENT}${PROMPT}`,
    );
  });

  test("should name the numbers when one question answers for several", async () => {
    // Arrange / Act
    const { output } = await ask(["4"], [SETTING], [2, 3, 4]);

    // Assert
    expect(output).toBe(
      `${SETTING}
${INDENT}${PROMPT.replace("Where does it go?", "Where do 2, 3 and 4 go?")}`,
    );
  });

  test("should take a wider choice when its confirm is yes", async () => {
    // Arrange / Act
    const { choices, output } = await ask(["2", "y"]);

    // Assert
    expect(choices).toEqual([2]);
    expect(output).toBe(`${SETTING}
${INDENT}${PROMPT}${INDENT}${WIDER_CONFIRM}`);
  });

  test("should ask again when a wider choice's confirm is not yes", async () => {
    // Arrange / Act
    const { choices, output } = await ask(["2", "", "4"]);

    // Assert
    expect(choices).toEqual([4]);
    expect(output).toBe(
      `${SETTING}
${INDENT}${PROMPT}${INDENT}${WIDER_CONFIRM}${INDENT}${PROMPT}`,
    );
  });

  test("should take the suggestion when input ends at a wider choice's confirm", async () => {
    // Arrange / Act
    const { choices } = await ask(["1"]);

    // Assert
    expect(choices).toEqual([3]);
  });
});
