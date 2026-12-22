# No silent loss, phase 3: the `gitconfig` switch

Steps for phase 3 of [`plan-no-silent-loss.md`](plan-no-silent-loss.md) (gap H). Started 2026-12-18. It carries out
step 2 of "After the finish" in [`plan-profile-isolation-5.md`](plan-profile-isolation-5.md).

## Step 1: Shared cases `[inline]`

The contract already covers both rules (Layers (program only), "`gitconfig` entries"); these cases pin them for the
real entries' shape before the switch. Neither needed a code change.

- `pull-gitconfig-profile-alias-kept`: a work-only alias in the profile layer survives a pull that brings a new base
  key (no sync point, IN by the repo's history).
- `sanitize-round-trip-gitconfig`: `sanitize` and `escapeBackslashes` in a `gitconfig` entry, as the real
  `.gitconfig` and Windows `.gitconfig.local` use them.

Also checked (not committed): the `gitconfig` merge prints each of the four real repo files back byte for byte, with
LF and with CRLF, so a machine with no profile layer gets the same bytes as under `whole`.

## Step 2: The switch ⚠ `[inline, needs the user's go]`

`sync-config.json`: `.gitconfig` and the three `.gitconfig.local` entries go from `merge: whole` to
`merge: gitconfig`. Needs every machine on `v1.13.0` or later (an older program doesn't know the merge type).

After the merge, on each machine: `mksync update`, `mksync pull`, `mksync status`. A machine whose profile or machine
layer is a whole copy from before the switch sees the base keys it lacks as removals on its next push: answer No to
keep them out of this machine only (a `#mksync:remove` marker replaces the copy's role).

## Step 3: Docs

`docs/configuration.md` (the entries' merge), `docs/plan-no-silent-loss.md` (phase 3 Done, "Needs the user"),
`docs/plan-profile-isolation-5.md` ("After the finish" step 2 done), `CHANGELOG.md` (Unreleased).
