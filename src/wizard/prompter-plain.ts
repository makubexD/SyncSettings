/**
 * The plain adapter: the prompts exactly as the contract fixes them, for
 * pipes, scripts and the shared cases. No hint, no counter, no colour, and no
 * back: `<` is an answer like any other.
 */
import { trimAnswer } from "../core/answer.ts";
import type { Prompter, Reply } from "./engine.ts";
import type { SetupIo } from "./setup.ts";

export function plainPrompter(io: SetupIo): Prompter {
  return {
    ask: async (question): Promise<Reply> => {
      io.write(question.asks);
      const line = await io.readLine();
      return line === undefined
        ? { kind: "end" }
        : { kind: "answer", text: trimAnswer(line) };
    },
    retry: (line) => {
      io.write(`${line}\n`);
    },
    endGroup: () => {
      io.write("\n");
    },
    note: (line) => {
      io.write(`${line}\n`);
    },
  };
}
