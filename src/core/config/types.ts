export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export interface ConfigError {
  readonly message: string;
  readonly code: 1 | 2;
  /** Set when the error is a missing value, naming its placeholder. */
  readonly placeholder?: string;
}

export type Os = "windows" | "linux" | "macos";

export type EntryType = "file" | "dir" | "dconf";

/** Where a prompt's suggested default comes from (contract "Sanitize and hydrate"). */
export const SUGGEST_SOURCES = [
  "gh-login",
  "gh-hosts-login",
  "origin-owner",
  "git-user-name",
  "git-user-email",
  "passwd-name",
  "gh-path",
] as const;

export type SuggestSource = (typeof SUGGEST_SOURCES)[number];

export interface SanitizeRule {
  readonly placeholder: string;
  readonly prompt: string;
  readonly default?: string;
  readonly defaultEnv?: string;
  readonly escapeBackslashes?: boolean;
  /** The sources to try, in order; the first that answers is the suggestion. */
  readonly suggest?: readonly SuggestSource[];
}

/** Contract "import entries", importStyle. */
export type ImportStyle = "markdown" | "shell";

export type MergeType = "whole" | "json" | "import" | "dconf" | "dir" | "gitconfig";

export interface ConfigV2Module {
  readonly description: string;
  readonly os?: readonly Os[];
  /** The profiles the module is on for; absent means every profile. */
  readonly profiles?: readonly string[];
}

export interface ConfigV2Entry {
  readonly file: string;
  readonly module: string;
  readonly merge: MergeType;
  readonly localPath?: string;
  readonly localPaths?: Readonly<Partial<Record<Os, string>>>;
  readonly os?: readonly Os[];
  readonly sanitize?: readonly SanitizeRule[];
  readonly localOnlyKeys?: readonly string[];
  /** A `json` entry's keyed arrays (contract "json entries, item keys"). */
  readonly arrayKeys?: Readonly<Record<string, string>>;
  readonly importName?: string;
  /** Contract "import entries": how the block's lines are written; `markdown` when unset. */
  readonly importStyle?: ImportStyle;
  readonly dconfPath?: string;
  readonly keys?: readonly string[];
  readonly elevate?: false;
  /** A file entry read for linked folders (contract "Linked folders"). */
  readonly linked?: true;
  /** Why a `whole` entry keeps a file that has a finer merge (`tools/check-config.ts`). */
  readonly keepWhole?: string;
  readonly description?: string;
}

export interface ConfigV2 {
  readonly schemaVersion: 2;
  readonly excludePatterns?: readonly string[];
  readonly modules: Readonly<Record<string, ConfigV2Module>>;
  readonly entries: readonly ConfigV2Entry[];
}
