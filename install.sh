#!/usr/bin/env bash
# Install or update SyncSettings on Linux and macOS: clone the repo (or
# fast-forward an existing clone), install the mksync program from the latest
# release (or link the clone's launcher with --runtime), then run setup.
# Designed to be piped into bash, so every line is a function definition and the
# last line runs the installer. It runs on macOS's bash 3.2, so keep it free of
# bash 4 syntax.
set -euo pipefail

# The download folder, removed when the installer exits.
work_tmp=''

# 1 when gh carries the clone and the release files: it is signed in and
# SYNCSETTINGS_RELEASE_URL names no other release. Decided once, in main.
gh_release=0

usage() {
    printf 'usage: install.sh [--yes] [--no-setup] [--runtime bun|node]\n'
    printf '  --yes                answer yes to the questions; setup still needs --profile on a\n'
    printf '                       personal machine or while the repo is public\n'
    printf '  --no-setup           clone and install mksync, but do not run setup\n'
    printf '  --runtime bun|node   link the clone launcher instead of downloading the program\n'
}

# The file the questions are read from: SYNCSETTINGS_TTY when set, else stdin
# when it is a terminal, else /dev/tty when it is readable, else /dev/null.
resolve_tty() {
    if [[ -n ${SYNCSETTINGS_TTY:-} ]]; then
        printf '%s' "$SYNCSETTINGS_TTY"
    elif [[ -t 0 ]]; then
        printf '/dev/stdin'
    elif { : < /dev/tty; } 2> /dev/null; then
        # -r passes without a controlling terminal; opening it is the real test.
        printf '/dev/tty'
    else
        printf '/dev/null'
    fi
}

# Read one answer from the answers source into $REPLY. Returns 1 at EOF, when
# nobody can answer, with REPLY empty.
read_answer() {
    local tty=$1
    REPLY=''
    if ! read -r REPLY 2> /dev/null < "$tty"; then
        REPLY=''
        return 1
    fi
}

# The system the installer runs for: SYNC_OS when set (linux or macos), else
# uname -s, as sync_os in scripts/linux/os.sh. Prints it and stops on anything
# else.
check_platform() {
    local os=${SYNC_OS:-} kernel
    if [[ -z $os ]]; then
        kernel=$(uname -s 2> /dev/null || printf 'unknown')
        case $kernel in
            Linux) os=linux ;;
            Darwin) os=macos ;;
            MINGW*|MSYS*|CYGWIN*)
                printf 'ERROR: on Windows, run the PowerShell installer from the README.\n' >&2
                exit 1
                ;;
            *)
                printf 'ERROR: unsupported system: %s.\n' "$kernel" >&2
                exit 1
                ;;
        esac
    fi
    case $os in
        linux|macos) printf '%s' "$os" ;;
        *)
            printf 'ERROR: SyncSettings runs on Linux, macOS and Windows; this is %s.\n' "$os" >&2
            exit 1
            ;;
    esac
}

# The install packages for the tools that are missing, space separated.
missing_packages() {
    local pkgs='' tool pkg
    for tool in git jq cmp; do
        pkg=$tool
        if [[ $tool == cmp ]]; then
            pkg=diffutils
        fi
        if ! command -v "$tool" > /dev/null 2>&1; then
            pkgs="${pkgs:+$pkgs }$pkg"
        fi
    done
    printf '%s' "$pkgs"
}

# Make git, jq and cmp available, offering apt-get when it exists.
ensure_tools() {
    local yes=$1 tty=$2 pkgs answer
    local -a packages
    pkgs=$(missing_packages)
    [[ -n $pkgs ]] || return 0

    if ! command -v apt-get > /dev/null 2>&1; then
        printf 'ERROR: install %s with your package manager, then run this again.\n' "$pkgs" >&2
        exit 1
    fi

    if (( ! yes )); then
        printf '  Install %s with sudo apt-get? [Y/n] ' "$pkgs"
        # EOF means nobody is there to answer: don't run sudo unattended.
        if ! read_answer "$tty"; then
            printf '\nERROR: install %s with your package manager, then run this again.\n' "$pkgs" >&2
            exit 1
        fi
        answer=$REPLY
        if [[ -n $answer && $answer != [Yy]* ]]; then
            printf 'ERROR: install %s with your package manager, then run this again.\n' "$pkgs" >&2
            exit 1
        fi
    fi

    if ! sudo apt-get update -q; then
        printf 'ERROR: the package install failed.\n' >&2
        exit 1
    fi
    read -r -a packages <<< "$pkgs"
    if ! sudo apt-get install -y ${packages[@]+"${packages[@]}"}; then
        printf 'ERROR: the package install failed.\n' >&2
        exit 1
    fi

    pkgs=$(missing_packages)
    if [[ -n $pkgs ]]; then
        printf 'ERROR: install %s with your package manager, then run this again.\n' "$pkgs" >&2
        exit 1
    fi
}

# True when the bash at $1 is version 4.4 or newer.
is_bash4() {
    "$1" -c '(( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) ))' > /dev/null 2>&1
}

# The Homebrew bash to run the engine with: the candidates in SYNC_BREW_BASH,
# space separated, else the two Homebrew prefixes. Prints the first one that is
# executable and version 4.4 or newer.
find_brew_bash() {
    local b
    local -a candidates
    read -r -a candidates <<< "${SYNC_BREW_BASH:-/opt/homebrew/bin/bash /usr/local/bin/bash}"
    for b in ${candidates[@]+"${candidates[@]}"}; do
        if [[ -x $b ]] && is_bash4 "$b"; then
            printf '%s' "$b"
            return 0
        fi
    done
    return 1
}

# Make bash 4.4 and jq available with Homebrew on macOS; never sudo. Prints the
# Homebrew bash to run setup with.
ensure_macos_tools() {
    local yes=$1 tty=$2 answer brew_bash
    if ! command -v brew > /dev/null 2>&1; then
        printf 'ERROR: install Homebrew first: https://brew.sh\n' >&2
        exit 1
    fi

    brew_bash=$(find_brew_bash || true)
    if [[ -z $brew_bash ]] || ! command -v jq > /dev/null 2>&1; then
        if (( ! yes )); then
            # The prompt goes to stderr: this function's stdout is the bash path.
            printf '  Install with Homebrew: brew install bash jq [Y/n] ' >&2
            # EOF means nobody is there to answer: don't install unattended,
            # as the apt prompt.
            if ! read_answer "$tty"; then
                printf '\nERROR: install bash and jq with Homebrew (brew install bash jq), then run this again.\n' >&2
                exit 1
            fi
            answer=$REPLY
            if [[ -n $answer && $answer != [Yy]* ]]; then
                printf 'ERROR: install bash and jq with Homebrew (brew install bash jq), then run this again.\n' >&2
                exit 1
            fi
        fi
        # brew's output goes to stderr: this function's stdout is the bash path.
        if ! brew install bash jq >&2; then
            printf 'ERROR: the Homebrew install failed.\n' >&2
            exit 1
        fi
        brew_bash=$(find_brew_bash || true)
        if [[ -z $brew_bash ]] || ! command -v jq > /dev/null 2>&1; then
            printf 'ERROR: install bash and jq with Homebrew (brew install bash jq), then run this again.\n' >&2
            exit 1
        fi
    fi
    printf '%s' "$brew_bash"
}

# True when the folder is itself a git clone with an origin remote.
is_clone_with_origin() {
    local dir=$1 top
    [[ -d $dir ]] || return 1
    top=$(git -C "$dir" rev-parse --show-toplevel 2> /dev/null) || return 1
    [[ $(readlink -f "$dir") == "$top" ]] || return 1
    git -C "$dir" remote get-url origin > /dev/null 2>&1
}

# True when $1 is a github.com URL: the only remote gh's credential helper is
# for.
is_github_url() {
    case $1 in
        https://github.com/*|git@github.com:*|ssh://git@github.com/*) return 0 ;;
    esac
    return 1
}

# Run git with the credential helper gh provides. The two -c options cover that
# one command only, so nothing is written to ~/.gitconfig.
git_gh() {
    git -c 'credential.https://github.com.helper=' \
        -c "credential.https://github.com.helper=!${GH:-gh} auth git-credential" "$@"
}

# Make git sign in to github.com as the clone's owner: the owner comes from the
# origin URL, and only when gh holds a token for that account does the clone get
# a credential helper that asks gh for it. The token is never read into the
# installer's output or stored. Writes nothing in any other case.
write_clone_login() {
    local dir=$1 origin rest owner helper
    origin=$(git -C "$dir" config --get remote.origin.url 2> /dev/null || true)
    case $origin in
        https://github.com/*) rest=${origin#https://github.com/} ;;
        ssh://git@github.com/*) rest=${origin#ssh://git@github.com/} ;;
        git@github.com:*) rest=${origin#git@github.com:} ;;
        *) return 0 ;;
    esac
    owner=${rest%%/*}
    [[ $owner =~ ^[A-Za-z0-9-]{1,39}$ ]] || return 0
    [[ -n $("${GH:-gh}" auth token --hostname github.com --user "$owner" 2> /dev/null) ]] || return 0

    helper="!f() { test \$1 = get || return 0; t=\$(gh auth token --hostname github.com --user $owner) && test -n \$t && echo username=$owner && echo password=\$t; }; f"
    if git -C "$dir" config --local --replace-all credential.https://github.com.helper '' \
        && git -C "$dir" config --local --add credential.https://github.com.helper "$helper"; then
        printf '  Git signs in to github.com as %s in %s\n' "$owner" "$dir"
    else
        # Undo a half write: the empty value alone would leave git with no helper.
        git -C "$dir" config --local --unset-all credential.https://github.com.helper 2> /dev/null || true
        printf 'WARNING: could not write the GitHub login to %s/.git/config.\n' "$dir" >&2
    fi
}

# Clone the repo, or fast-forward an existing clone, then check it looks like
# SyncSettings. With gh signed in, the clone carries gh's credential helper,
# and so does a pull from github.com, where a pull from anywhere else has none.
install_repo() {
    local dir=$1 url=$2 ref=$3 origin git_cmd=git

    if (( gh_release )); then
        git_cmd=git_gh
    fi

    if is_clone_with_origin "$dir"; then
        origin=$(git -C "$dir" remote get-url origin 2> /dev/null || true)
        if ! is_github_url "$origin"; then
            git_cmd=git
        fi
        if ! "$git_cmd" -C "$dir" pull --ff-only -q; then
            printf 'ERROR: could not update %s; resolve it and run this again.\n' "$dir" >&2
            exit 1
        fi
        printf '  Updated %s\n' "$dir"
    else
        if [[ -e $dir ]] && [[ -n $(ls -A "$dir" 2> /dev/null) ]]; then
            printf "ERROR: %s exists and isn't a SyncSettings clone; set SYNCSETTINGS_DIR.\n" "$dir" >&2
            exit 1
        fi
        if ! "$git_cmd" clone -q --branch "$ref" "$url" "$dir"; then
            printf 'ERROR: could not clone %s.\n' "$url" >&2
            exit 1
        fi
        printf '  Cloned into %s\n' "$dir"
    fi

    if [[ ! -f $dir/mksync || ! -f $dir/sync-config.json ]]; then
        printf "ERROR: %s doesn't look like SyncSettings.\n" "$dir" >&2
        exit 1
    fi

    if (( gh_release )); then
        write_clone_login "$dir"
    fi
}

# The release asset for this system: SYNC_ARCH overrides uname -m, as SYNC_OS
# overrides uname -s. Prints the name, or stops when there is no program for it.
program_asset() {
    local os=$1 arch
    arch=${SYNC_ARCH:-$(uname -m 2> /dev/null || printf 'unknown')}
    case "$os $arch" in
        'linux x86_64') printf 'mksync-linux-x64' ;;
        'linux aarch64'|'linux arm64') printf 'mksync-linux-arm64' ;;
        'macos arm64') printf 'mksync-darwin-arm64' ;;
        *)
            printf 'ERROR: no mksync program for %s %s.\n' "$os" "$arch" >&2
            exit 1
            ;;
    esac
}

# The latest release tag: under file:// the <base>/latest file holds it; over
# https it is the last part of the URL the <base>/latest redirect ends at.
release_tag() {
    local base=$1 url
    case $base in
        file://*) curl -fsSL "$base/latest" ;;
        *)
            url=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$base/latest")
            printf '%s' "${url##*/}"
            ;;
    esac
}

# The latest release tag: through gh when it is signed in, else release_tag.
latest_tag() {
    local base=$1
    if (( gh_release )); then
        "${GH:-gh}" release view --repo makubexD/SyncSettings --json tagName -q .tagName 2> /dev/null
    else
        release_tag "$base"
    fi
}

# Download $1 to $2, or stop with the URL that failed.
fetch_release_file() {
    if ! curl -fsSL -o "$2" "$1"; then
        printf 'ERROR: could not download %s.\n' "$1" >&2
        exit 1
    fi
}

# Download the release asset and SHA256SUMS through gh into $3, for a private
# repo too.
fetch_gh_release() {
    local tag=$1 asset=$2 dir=$3
    if ! "${GH:-gh}" release download "$tag" --repo makubexD/SyncSettings \
        -p "$asset" -p SHA256SUMS -D "$dir" > /dev/null 2>&1; then
        printf 'ERROR: could not download %s.\n' \
            "https://github.com/makubexD/SyncSettings/releases/download/$tag/$asset" >&2
        exit 1
    fi
}

# The SHA256 of a file, hash only.
sha256_file() {
    local text
    if command -v sha256sum > /dev/null 2>&1; then
        text=$(sha256sum "$1")
    else
        text=$(shasum -a 256 "$1")
    fi
    printf '%s' "${text%% *}"
}

# The digest SHA256SUMS holds for $2, or failure when it has no line for it.
sum_for() {
    local sums=$1 name=$2 line
    while IFS= read -r line || [[ -n $line ]]; do
        case $line in
            *" $name")
                line=${line% "$name"}
                printf '%s' "${line%% *}"
                return 0
                ;;
        esac
    done < "$sums"
    return 1
}

# True when the symlink $1 resolves inside the clone $2.
link_into_clone() {
    local link=$1 dir=$2 resolved
    [[ -L $link ]] || return 1
    resolved=$(readlink -f "$link" 2> /dev/null) || return 1
    case $resolved in
        "$dir"/*) return 0 ;;
        *) return 1 ;;
    esac
}

# Remove the old ~/.local/bin/sync link earlier installers made into the clone.
# Any other file at that path is left alone, with nothing printed.
remove_old_sync_link() {
    local dir=$1 link=$HOME/.local/bin/sync
    [[ -L $link ]] || return 0
    dir=$(cd "$dir" && pwd -P) || return 0
    if link_into_clone "$link" "$dir"; then
        rm -f "$link"
        printf 'removed the old sync link\n'
    fi
}

# True when $bin/mksync may be written: it is absent, a symlink into the clone,
# or a file already byte-identical to $3. Anything else keeps the conflict
# error and stops. Returns 1 for the identical file, so it is left as is.
check_conflict() {
    local link=$1 dir=$2 source=$3
    [[ -e $link || -L $link ]] || return 0
    link_into_clone "$link" "$dir" && return 0
    if [[ -f $link && ! -L $link ]] && cmp -s "$link" "$source"; then
        return 1
    fi
    printf 'ERROR: %s already exists; remove it and run this again.\n' "$link" >&2
    exit 1
}

# Tell the user how to put $1 on PATH when it is not there yet. $2 is the OS.
path_hint() {
    local bin=$1 os=$2 file
    case ":$PATH:" in
        *":$bin:"*) return 0 ;;
    esac
    # The literal ~ is for the reader, not a path to expand.
    # shellcheck disable=SC2088
    if [[ $os == macos ]]; then
        file='~/.zprofile'
    else
        file='~/.bashrc'
    fi
    printf '  Add this line to %s, then open a new terminal: export PATH="%s:%s"\n' "$file" "$bin" "\$PATH"
}

# Install mksync into $2: the latest release's program for this OS and CPU,
# checked against SHA256SUMS; or, with a non-empty $4, the
# clone's launcher linked there for that runtime.
install_program() {
    local dir=$1 bin=$2 os=$3 runtime=${4:-} base tmp tag asset hash link inst
    # Resolve the clone once, so "a symlink into the clone" compares real paths.
    dir=$(cd "$dir" && pwd -P)
    link=$bin/mksync

    if [[ -n $runtime ]]; then
        if check_conflict "$link" "$dir" "$dir/mksync"; then
            mkdir -p "$bin"
            ln -sfn "$dir/mksync" "$link"
        fi
        path_hint "$bin" "$os"
        return 0
    fi

    asset=$(program_asset "$os")
    base=${SYNCSETTINGS_RELEASE_URL:-https://github.com/makubexD/SyncSettings/releases}
    tmp=$(mktemp -d)
    work_tmp=$tmp
    trap 'if [[ -n $work_tmp ]]; then rm -rf "$work_tmp"; fi' EXIT

    # GitHub's latest link lands on /releases while no release exists, so a
    # tag that isn't v<x.y.z> means there is none.
    if ! tag=$(latest_tag "$base") || [[ ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        printf 'ERROR: could not find the latest release at %s.\n' "$base" >&2
        exit 1
    fi
    if (( gh_release )); then
        fetch_gh_release "$tag" "$asset" "$tmp"
    else
        fetch_release_file "$base/download/$tag/$asset" "$tmp/$asset"
        fetch_release_file "$base/download/$tag/SHA256SUMS" "$tmp/SHA256SUMS"
    fi

    hash=$(sum_for "$tmp/SHA256SUMS" "$asset" || true)
    if [[ -z $hash || $(sha256_file "$tmp/$asset") != "$hash" ]]; then
        printf 'ERROR: %s: checksum does not match SHA256SUMS.\n' "$asset" >&2
        exit 1
    fi

    if check_conflict "$link" "$dir" "$tmp/$asset"; then
        mkdir -p "$bin"
        inst=$(mktemp "$bin/.mksync.XXXXXX")
        cat "$tmp/$asset" > "$inst"
        chmod 0755 "$inst"
        mv -f "$inst" "$link"
    fi
    path_hint "$bin" "$os"
}

# Run `mksync setup` inside the clone, so it finds the repo and records it, with
# stdin from the answers source and --yes when given.
run_setup() {
    local bin=$1 yes=$2 tty=$3 dir=$4 rc=0
    [[ $bin == /* ]] || bin=$PWD/$bin
    [[ $tty == /* ]] || tty=$PWD/$tty
    local errors
    if (( yes )); then
        (cd "$dir" && "$bin/mksync" setup --yes < "$tty") || rc=$?
    elif [ -t 0 ] < "$tty"; then
        (cd "$dir" && "$bin/mksync" setup < "$tty") || rc=$?
    else
        # No terminal: setup's errors are kept so the no-terminal stop is told
        # apart from any other exit 2 (a bad machine name, say). The program is
        # installed, so that stop still ends the install with success.
        errors=$(mktemp)
        (cd "$dir" && "$bin/mksync" setup < "$tty" 2> "$errors") || rc=$?
        cat "$errors" >&2
        if (( rc == 2 )) && grep -Fxq 'ERROR: setup needs a terminal or --yes.' "$errors"; then
            rm -f "$errors"
            printf '  Setup needs a terminal. Run mksync setup when ready.\n'
            return 0
        fi
        rm -f "$errors"
    fi
    if (( rc != 0 )); then
        exit "$rc"
    fi
}

main() {
    local yes=0 no_setup=0 url dir ref bin tty os runtime='' brew_bash=''
    while (( $# > 0 )); do
        case $1 in
            --yes) yes=1; shift ;;
            --no-setup) no_setup=1; shift ;;
            --runtime)
                shift
                if (( $# == 0 )); then
                    usage >&2
                    exit 1
                fi
                runtime=$1
                case $runtime in
                    bun|node) ;;
                    *)
                        usage >&2
                        exit 1
                        ;;
                esac
                shift
                ;;
            *)
                usage >&2
                exit 1
                ;;
        esac
    done

    url=${SYNCSETTINGS_REPO_URL:-https://github.com/makubexD/SyncSettings.git}
    dir=${SYNCSETTINGS_DIR:-$HOME/SyncSettings}
    ref=${SYNCSETTINGS_REF:-master}
    bin=${SYNCSETTINGS_BIN:-$HOME/.local/bin}

    os=$(check_platform)

    tty=$(resolve_tty)

    # Once the repo is private, the clone and the release files both need a
    # sign-in: gh carries them when it is signed in and no release URL
    # overrides its GitHub one.
    if [[ -z ${SYNCSETTINGS_RELEASE_URL:-} ]] && "${GH:-gh}" auth status > /dev/null 2>&1; then
        gh_release=1
    fi

    if [[ $os == macos ]]; then
        brew_bash=$(ensure_macos_tools "$yes" "$tty")
    else
        ensure_tools "$yes" "$tty"
    fi
    install_repo "$dir" "$url" "$ref"
    remove_old_sync_link "$dir"
    install_program "$dir" "$bin" "$os" "$runtime"

    if (( ! no_setup )); then
        run_setup "$bin" "$yes" "$tty" "$dir"
    fi

    printf '  Installed. Run mksync any time.\n'
}

main "$@"
