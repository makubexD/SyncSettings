#!/usr/bin/env bash
# Time mksync's commands in a throwaway HOME and a fresh clone (dev only).
#
# Usage: tools/bench.sh [--engine <path>] [--runs <n>]
#
# Prints one line per command: its median in milliseconds, then every run.
# The last line times `git fetch -q origin master` alone. The real HOME is never
# touched, and the temp folder is deleted on exit. Default engine: dist/mksync.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
engine=$REPO/dist/mksync
runs=5

die() {
    printf 'bench: %s\n' "$1" >&2
    exit 2
}

while [[ $# -gt 0 ]]; do
    case $1 in
    --engine)
        [[ $# -ge 2 ]] || die '--engine needs a path'
        engine=$2
        shift 2
        ;;
    --runs)
        [[ $# -ge 2 ]] || die '--runs needs a number'
        runs=$2
        shift 2
        ;;
    *) die "unknown option: $1" ;;
    esac
done

[[ $runs =~ ^[1-9][0-9]*$ ]] || die "--runs: $runs is not a positive number"
[[ -f $engine ]] || die "--engine: $engine is not a file"
engine=$(cd "$(dirname "$engine")" && pwd)/$(basename "$engine")
origin=$(git -C "$REPO" remote get-url origin) || die 'this repo has no origin'

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home"
export HOME=$work/home
unset XDG_CONFIG_HOME XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME
# Nothing from the caller's shell may point a command at a real account or file.
unset GH_TOKEN GITHUB_TOKEN GH_CONFIG_DIR GIT_CONFIG_GLOBAL MKSYNC_TRACE
# The URL is never printed: it could carry a token.
git clone -q "$origin" "$work/clone" || die "cloning this repo's origin failed"
cd "$work/clone"

now_ms() {
    local ns
    ns=$(date +%s%N)
    printf '%s' "$((ns / 1000000))"
}

# The median of the numbers given, as a whole number (the lower middle one for
# an even count).
median() {
    printf '%s\n' "$@" | sort -n | sed -n "$((($# + 1) / 2))p"
}

# time_runs <label> <command…>: runs the command `runs` times, output dropped.
time_runs() {
    local label=$1
    shift
    local times=() i start
    for ((i = 0; i < runs; i++)); do
        start=$(now_ms)
        "$@" </dev/null >/dev/null 2>&1 || true
        times+=("$(($(now_ms) - start))")
    done
    printf '%-12s %6s ms  (%s)\n' "$label" "$(median "${times[@]}")" "${times[*]}"
}

time_runs --version "$engine" --version
for command in check status diff preview statusline doctor; do
    time_runs "$command" "$engine" "$command"
done
time_runs 'git fetch' git fetch -q origin master
