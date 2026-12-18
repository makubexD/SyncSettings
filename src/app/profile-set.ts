/**
 * `profile set <name> --reach all|profile` (contract "mksync profile set",
 * "Profile reach"): write a profile's reach into the store that holds the
 * profile.
 */

import { SymlinkRefusal } from "../adapters/atomic.ts";
import {
  missingProfilePath,
  readStore,
  writeStoreProfile,
} from "../adapters/store.ts";
import type { ProfileSetCommand } from "../cli/parse.ts";
import { escapeControl } from "../core/answer.ts";
import type { ConfigV2 } from "../core/config/types.ts";
import { failure } from "./export.ts";
import type { Result } from "./export.ts";

/** The deprecation line the old form prints first on stderr; nothing for
 * the new form (contract "mksync profile set", The old form). */
export function oldFormWarning(command: ProfileSetCommand): string {
  if (command.oldForm !== true) {
    return "";
  }
  const name = escapeControl(command.target);
  return `warning: 'mksync profile set ${name} reach ${command.reach}' is deprecated and will be removed. Use 'mksync profile set ${name} --reach ${command.reach}'.
`;
}

/** Write the reach, after the old form's warning when it was used. */
export function executeProfileSet(
  repoRoot: string,
  config: ConfigV2,
  state: string,
  command: ProfileSetCommand,
): Result {
  const result = writeReach(repoRoot, config, state, command);
  return { ...result, stderr: `${oldFormWarning(command)}${result.stderr}` };
}

/**
 * Write the reach and say so. The same value again writes nothing and says it
 * already is; an unknown profile is exit 1, as `profile show`.
 */
function writeReach(
  repoRoot: string,
  config: ConfigV2,
  state: string,
  command: ProfileSetCommand,
): Result {
  const store = readStore(state, repoRoot, config);
  if (!store.ok) {
    return failure(store.error.message, store.error.code);
  }
  const name = escapeControl(command.target);
  const profile = store.value.profiles.find(
    (held) => held.name === command.target,
  );
  if (profile === undefined) {
    const path = missingProfilePath(store.value, command.target);
    return failure(`ERROR: profile ${name} not found: ${escapeControl(path)}`);
  }
  if (profile.reach === command.reach) {
    return {
      code: 0,
      stdout: `Profile ${name}: reach is already ${command.reach}.\n`,
      stderr: "",
    };
  }
  try {
    writeStoreProfile(store.value.location, {
      ...profile,
      reach: command.reach,
    });
  } catch (error) {
    if (error instanceof SymlinkRefusal) {
      return failure(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(`ERROR: cannot write profile ${name}: ${message}`);
  }
  return {
    code: 0,
    stdout: `Profile ${name}: reach is now ${command.reach}.\n`,
    stderr: "",
  };
}
