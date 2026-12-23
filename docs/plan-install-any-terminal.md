# Install from any terminal

**Done** in the split's S4, 2026-12-22 ([steps](plan-split-repo-4.md)). Approved by the user on 2026-12-18. Folded
into the split's S4 on 2026-12-19
([`plan-split-repo.md`](plan-split-repo.md)): the program downloads from its public release, so the `gh api` lines
below become plain `curl … | bash` and `irm … | iex`; the rest of this plan stands.

Found while looking at another tool's `curl … | bash` installer, which detects Windows in Git Bash with `uname -s`. Most
well-known tools (bun, uv, deno, pnpm, chezmoi) publish two commands, one for Linux and macOS and one for Windows,
because the line to type differs per shell anyway. mksync keeps that, and makes each line work in every terminal of
its OS:

| Terminal | Command | Runs |
| --- | --- | --- |
| Linux, macOS (bash, zsh) | `gh api … install.sh \| bash` (today's) | `install.sh` |
| Windows: PowerShell 5.1 or 7, cmd, Git Bash | `powershell -NoProfile -ExecutionPolicy Bypass -c "gh api … install.ps1 \| Out-String \| iex"` | `install.ps1` |
| Windows: Git Bash, pasting the Linux line | `install.sh` sees `MINGW*`/`MSYS*`/`CYGWIN*` and runs the Windows line itself (today it stops) | `install.ps1` |

- Downloads stay on `gh api`, so the commands keep working once the repo is private (GitHub Free has no private
  Pages, and raw URLs need a token).
- Prompts already read the terminal when the script is piped (`install.sh` uses `/dev/tty`; `iex` runs in the
  console), and setup with no terminal stops with a hint (`v1.17.0`).
- Fallback if a Windows program can't read the keyboard from Git Bash's terminal: install anyway and print
  `open PowerShell and run mksync setup`.

Confirm on Windows (final machine round): the Windows line in cmd, PowerShell 7 and Git Bash (mintty, UCRT64), and
the Linux line's handoff in Git Bash, each through setup's first question.
