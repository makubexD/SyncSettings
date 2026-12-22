/** The run's terminal output: printed lines and the setup flow's io. A leaf
 * module, so `run.ts` and `export.ts` both use it without importing each other. */
import { type LineReader, lineReader, withoutBom } from "../adapters/process.ts";
import type { SetupIo } from "../wizard/setup.ts";

/** Lines joined for printing, each ending in a newline; none prints nothing. */
export function writeLines(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/**
 * Contract "No terminal": end of input before any answer, with stdin not a
 * terminal, stops the command at that question. It unwinds to the entry
 * point, as an interrupt does, which prints
 * `ERROR: <command> needs a terminal or --yes.` and exits 2; a command that
 * must undo work first (push's repo folder) catches it, undoes, and rethrows.
 */
export class NoTerminalStop extends Error {
  constructor() {
    super("end of input before any answer, with no terminal");
    this.name = "NoTerminalStop";
  }
}

/** The line a {@link NoTerminalStop} prints, naming the command typed;
 * `offerYes` when the command takes `--yes` and it was not given. */
export function noTerminalLine(command: string, offerYes: boolean): string {
  return offerYes
    ? `ERROR: ${command} needs a terminal or --yes.`
    : `ERROR: ${command} needs a terminal.`;
}

/**
 * Wrap a line reader with the no-terminal rule: the first read that ends
 * input, before any line was read, throws {@link NoTerminalStop} unless stdin
 * is a terminal or the run was interrupted (Ctrl-C keeps exit 130). A piped
 * empty line is an answer.
 */
export function guardFirstRead(
  read: () => Promise<string | undefined>,
  stdinIsTerminal: boolean,
  interrupted: () => boolean,
): () => Promise<string | undefined> {
  let answered = false;
  return async () => {
    const line = await read();
    if (line !== undefined) {
      answered = true;
      return line;
    }
    if (!answered && !stdinIsTerminal && !interrupted()) {
      throw new NoTerminalStop();
    }
    return undefined;
  };
}

/** The setup flow's terminal: text to stdout, answers from stdin. */
export interface SetupTerminal {
  readonly io: SetupIo;
  /** Stops reading stdin, so a program run next gets the terminal; Ctrl-C
   * still aborts `io.signal` until `close`. */
  closeInput(): void;
  close(): void;
}

/** How a terminal treats Ctrl-C. */
export interface SetupTerminalOptions {
  /** Contract "Cancel and interrupt": the first SIGINT aborts `io.signal`
   * and ends a waiting `readLine` with `undefined`, instead of killing the
   * process; a second one kills it as usual. Only `setup` asks for this, so
   * Ctrl-C at another command's question still stops the program. */
  readonly cancelOnInterrupt?: boolean;
}

/**
 * `setup`'s io: text goes to stdout at once, so a question shows before its
 * answer is read; `readLine` pulls stdin lines on demand, `undefined` at end
 * of input.
 */
export function setupTerminal(
  options: SetupTerminalOptions = {},
): SetupTerminal {
  let reader: LineReader | undefined;
  const queued: string[] = [];
  const waiting: ((line: string | undefined) => void)[] = [];
  let ended = false;
  let first = true;
  // Windows PowerShell puts a byte order mark before text it pipes in; it is
  // never part of the first answer (contract "Sanitize and hydrate").
  const push = (raw: string): void => {
    const line = first ? withoutBom(raw) : raw;
    first = false;
    const resolve = waiting.shift();
    if (resolve === undefined) {
      queued.push(line);
    } else {
      resolve(line);
    }
  };
  const end = (): void => {
    ended = true;
    for (const resolve of waiting.splice(0)) {
      resolve(undefined);
    }
  };
  const controller =
    options.cancelOnInterrupt === true ? new AbortController() : undefined;
  const interrupted = (): void => {
    // The prompt has no newline yet; at a terminal the cancel line starts on
    // its own line. Piped output keeps the contract's bytes.
    if (process.stdout.isTTY) {
      process.stdout.write("\n");
    }
    controller?.abort();
    end();
  };
  if (controller !== undefined) {
    process.once("SIGINT", interrupted);
  }
  return {
    io: {
      ...(controller === undefined ? {} : { signal: controller.signal }),
      write: (text) => {
        process.stdout.write(text);
      },
      readLine: guardFirstRead(
        async () => {
          if (reader === undefined) {
            reader = lineReader(process.stdin);
            reader.reader.on("line", push);
            reader.reader.on("close", end);
          }
          const line = queued.shift();
          if (line !== undefined) {
            return line;
          }
          if (ended) {
            return undefined;
          }
          return new Promise((resolve) => {
            waiting.push(resolve);
          });
        },
        process.stdin.isTTY === true,
        () => controller?.signal.aborted === true,
      ),
    },
    closeInput: () => {
      reader?.release();
    },
    close: () => {
      process.off("SIGINT", interrupted);
      reader?.release();
    },
  };
}

/**
 * The terminal with a line already read put back in front: setup reads one
 * line to tell piped answers from no terminal before its first question, and
 * that line is the first answer.
 */
export function replayFirst(
  terminal: SetupTerminal,
  line: string | undefined,
): SetupTerminal {
  let pending = line;
  return {
    ...terminal,
    io: {
      ...terminal.io,
      readLine: () => {
        if (pending === undefined) {
          return terminal.io.readLine();
        }
        const first = pending;
        pending = undefined;
        return Promise.resolve(first);
      },
    },
  };
}
