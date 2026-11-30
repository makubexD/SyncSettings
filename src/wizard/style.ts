/**
 * Terminal choice, colour and symbols for setup's terminal adapter
 * (docs/plan-friendly.md Decided 5, docs/plan-friendly-3.md Decided 11). Pure:
 * the caller passes the environment and whether each stream is a terminal.
 */

/** The environment variables these rules read. */
export type StyleEnv = Readonly<Record<string, string | undefined>>;

/** What `isTerminal` reads. */
export interface TerminalFacts {
  readonly stdinTty: boolean;
  readonly stdoutTty: boolean;
  readonly env: StyleEnv;
}

/** The terminal adapter runs only when both streams are terminals and
 * `TERM` isn't `dumb`; otherwise the plain adapter prints today's bytes. */
export function isTerminal(facts: TerminalFacts): boolean {
  return facts.stdinTty && facts.stdoutTty && facts.env.TERM !== DUMB;
}

const DUMB = "dumb";

/** `FORCE_COLOR` values that turn colour off. */
const FORCE_OFF: ReadonlySet<string> = new Set(["0", "false"]);

/**
 * Colour for one stream, first match wins: `FORCE_COLOR` set (`0` or `false`
 * off, anything else on); `NO_COLOR` set and non-empty off; `TERM=dumb` off;
 * else on only when that stream is a terminal.
 */
export function colourOn(env: StyleEnv, streamTty: boolean): boolean {
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    return !FORCE_OFF.has(force);
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return false;
  }
  if (env.TERM === DUMB) {
    return false;
  }
  return streamTty;
}

/** The locale variables, first non-empty wins (an empty one is unset, as in POSIX). */
const LOCALE_VARIABLES = ["LC_ALL", "LC_CTYPE", "LANG"] as const;

const UTF8 = /utf-?8/i;

/**
 * UTF-8 boxes and symbols: on Windows only in Windows Terminal (`WT_SESSION`
 * set); elsewhere when the first non-empty of `LC_ALL`, `LC_CTYPE`, `LANG` names
 * UTF-8 (`UTF-8` or `utf8`, any case). Else ASCII.
 */
export function unicodeOn(env: StyleEnv, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return env.WT_SESSION !== undefined;
  }
  const locale = LOCALE_VARIABLES.map((name) => env[name]).find(
    (value) => value !== undefined && value !== "",
  );
  return locale !== undefined && UTF8.test(locale);
}

/** The styles the terminal adapter paints with. */
export type Style = "bold" | "dim" | "green" | "yellow" | "red";

/** ANSI SGR codes per style. */
const SGR: Readonly<Record<Style, string>> = {
  bold: "1",
  dim: "2",
  green: "32",
  yellow: "33",
  red: "31",
};

const RESET = "\u001b[0m";

/** `text` in `style`, reset after; unchanged when colour is off. */
export function paint(on: boolean, style: Style, text: string): string {
  return on ? `\u001b[${SGR[style]}m${text}${RESET}` : text;
}
