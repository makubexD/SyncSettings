---
name: next
description: Run the next step of the current plan, keep going through later steps, finish the plan (report, review, merge, roadmap, alert) when none are left, and draft the next phase's plan once it is finished.
argument-hint: "[--force] [plan path]"
disable-model-invocation: true
---

# Run the plan

Arguments from the user: $ARGUMENTS

`--force` only matters to the `context-gate` hook, which has already run; drop it. If a `context-gate:` note says the
context is over the limit, do only what it says and stop, unless a finish is already running (it has its own 250k limit,
below); then the note is advice. Then run `plan-next --body [plan path]`
from the repo and act on its JSON. Name the plan and step in your first line, e.g. `docs/plan-x.md, step 4: <title>`.
Work from `body`, the step's own text. Read the full plan only when the body refers to other parts of it.

If `gaps` is not empty, name the missing steps in one line (e.g. `gaps: steps 3 and 5 have no commit`), then carry on.

## `state: next`

- **Worker step** (`tag` is null or starts with `worker`): read `~/.claude/skills/mk-delegate/SKILL.md` once, with the
  Read tool (a `cat` comes back cut and costs three re-reads), skip it if it's already in this session, and follow it
  for this step. The effort comes from the tag (`worker:high: reasoning: …` means `high`), and the default is `medium`.
- **`[inline: …]` step**: say in one line that you're working inline and why, quoting the tag, then do the step yourself.
- After the step is accepted and committed with its trailers, run `plan-next --body` again and carry on with the next
  step without asking. Stop only where **Stops** below says to: a rejection or failure, a classifier denial,
  a review finding you can't settle, or the end of a phase.
- If a hook adds a line telling you to stop for `/clear`, commit the step you just accepted (if it isn't already),
  send a push notification, and stop with one line: `/clear, then /next`. If no steps are left, ignore it and finish.

## `state: done`

Finish the plan, in this order. Start the finish only under the 200k `/clear` gate; at or over it, push-notify and stop
with `/clear, then /next`, so a fresh session runs the whole finish. Once started, it may run up to 250k tokens of
context; over that, push-notify and stop with `/clear, then /next`.

1. Run `workflow-report .` and note anything wrong it shows: errors, rework, steps done inline without a reason.
2. Review the whole feature, once, at the tier **Review tiers** (below) gives its diff. On the docs tier, read the diff
   yourself and spawn no agent. Otherwise: if the repo's `.claude/agents/` has a `*code-reviewer.md`, run it: prefer a
   language-prefixed one (`py-code-reviewer.md`) over the shared `code-reviewer.md`, and on a diff in several languages
   run one per language touched. On the full tier, also run the `*security-auditor.md` for that language, when there is
   one and the diff touches input handling, auth, secrets or subprocess calls. With no `*code-reviewer.md`, spawn
   `agent-skills:code-reviewer`; don't run `/agent-skills:review`, which reviews inline on the main model. Never both
   a repo reviewer and `agent-skills:code-reviewer`. Spawn every reviewer and auditor with `model: opus` (the
   `reviewer-model-guard` hook denies any other model) and the tier's effort. End each of their prompts with
   `Don't call the advisor.` Fix their findings on the same branch, in one round only, then re-review as **Review
   tiers** says. If you can't settle a finding, alert the user and stop.
3. Run the repo's full test suite once. A failure is a finding: fix it on the branch, or alert the user and stop.
4. Mark the phase done in the roadmap (`docs/plan-<topic>.md`) if there is one, and update the project memory with
   what's done and what comes next. Delete finished plan files only if the roadmap or the repo's rules say so.
   Commit this with a `Plan-Done: <plan path>` trailer (above `Route: unplanned`), so `plan-next` reports `finished`.
5. **No PR** (the work is committed on the default branch, as in `~/.claude`): skip to step 8.
6. Push the branch and open the PR if there isn't one. Put the tier line from **Review tiers** in its body. If the repo has a `review-gate` workflow, add the `reviewed`
   label, but only after the review covered the final commit: `gh pr edit <n> --add-label reviewed`.
7. Wait for checks with `gh pr checks <n> --watch` in the background, then run `pr-ready <n>`.
   - Exit 0: merge with `gh pr merge <n> --merge --delete-branch`, written as one plain command.
   - Exit 1: send the reasons and the PR link, and stop. Don't merge, and don't try another route.
8. Send a push notification: the plan finished, plus the PR or merge result. Reply in a few lines.

## Review tiers

For every PR, plan or not.

| Diff                                                         | Review                                    |
| ------------------------------------------------------------ | ----------------------------------------- |
| Docs only: `*.md` files, excluding instruction files (below) | no agent; the main session reads the diff |
| At most 100 changed lines, and not sensitive (below)         | light: one code reviewer, Opus, medium    |
| Tests-only, 400 lines at most, not sensitive (bullet below)  | light: one code reviewer, Opus, medium    |
| Anything else                                                | full: Opus, high, auditor when due        |

- A plan file (`docs/plan-*.md`) is reviewed at high when it is written; a PR holding only plan files stays on the docs row.
- **Instruction files** are never docs: `CLAUDE*.md`, `AGENTS.md`, any file they `@`-import (e.g. `RTK.md`), memory
  files, and anything under `skills/`, `agents/`, `commands/`, `output-styles/` or `.claude/`. Code and config under
  `docs/` (scripts, `*.html`, `*.json`) are not docs either. All of these get at least the light tier.
- **Tests-only rule** (rows are matched top to bottom, first match wins): every changed file is under `tests/` (helpers,
  fixtures and data there count; test-like files elsewhere don't) or is a non-instruction `*.md`, the diff has at most
  400 changed lines, and it is not sensitive. Sensitive is judged by the changed paths, as the evidence was. PR body line:
  `Review: light (tests)`, so the recheck can find these. Evidence: second Results section of
  `docs/routing-criteria-proposal.md`: in 17 invoice-bot PRs (101-400 lines) it lost no `behavior` or `contract` High,
  but it would likely miss test and doc Highs (PRs 208, 335); only 2 of the 17 had a High. Larger diffs are untested.
  Recheck after about 50 more PRs.
- **Sensitive**, so never light: auth, secrets, user or external input, subprocess calls, money or payments, database
  migrations, CI and release files, hooks and permissions. User-facing work (UI, copy, API design) is never light
  either. A repo's own stricter rule wins.
- **Changed lines**: additions plus deletions of `git diff --numstat <base>...HEAD`, with lockfiles and generated
  files filtered out. Without a PR, `<base>` is the plan's commit.
- **After fixes**: one re-review at medium effort, given the findings and only the fix diff. None when every finding fixed
  was Optional or Nit.
- **One agent review per PR**: a coordinator doesn't review again a PR labelled `reviewed` that covers its final commit.
- **`reviewed`** means the final commit is covered, by the rows above.
- The PR body records the tier in one line: `Review: docs`, `Review: light` (or `Review: light (tests)`) or `Review: full`.

## `state: finished`

- **An open PR for the current branch** (`gh pr view --json number,state`): resume the finish at its step 7 (checks,
  `pr-ready`, merge), then step 8.
- **Otherwise, draft what comes next.** Find the roadmap: `docs/plan-<topic>.md` for a finished
  `docs/plan-<topic>-<phase>.md`, else the project memory's "next". Write the next phase's step-level plan as
  `docs/plan-<topic>-<phase>.md` (flow step 2 in `CLAUDE.md`), run the repo's formatter and `plan-next --check` on it,
  commit it (`docs: plan <feature>`, `Route: unplanned`), push-notify, and stop with one line:
  `Review docs/plan-<x>.md, then /next`.
- **Nothing left** in the roadmap or memory: say so in one line.

## `state: none`

Say that no plan was found in this repo's history, and ask for a plan path (`/next docs/plan-<feature>.md`).

## Any plan you write

After writing or editing a plan file: the repo's formatter, `plan-next --check`, then commit it at once. Never leave a
plan uncommitted at a stop: after `/clear` an uncommitted plan is invisible to `/next`.

## Review and stops

- **Review** each step: `git diff`, rerun the step's test command and lint on the changed files, check the scope; show
  the evidence when asked. The full suite runs once, in the finish. Each worker step goes through `/mk-delegate`,
  limited to that step's files.
- **Accept and commit**, then send the next step without asking: the committed plan is the approval.
- **Stops**: a rejection or failure (exit 124, max turns), a classifier denial, or the end of the phase or plan. Exit 75
  is not a stop: see **Worker unavailable**.
  Reject with a concrete reason and resend once; after two rejections, do the step in the main session. After a
  `medium` rejection for wrong logic (not a bad spec), resend once at `high` with `--why escalation`. After a
  timeout, split the step and send the pieces at `medium`, even under a `high` tag.
- **Low balance**: a worker summary with a `mk-exec: LOW BALANCE …` line is not a stop. Push-notify the line once
  per session, so the user tops up, and keep going.
- **Context gate**: the `context-gate` hook adds its line after a worker notification or a plan-step commit when the
  context is at or over 200k, or 70% of the model's window when that's smaller (auto-compact comes at about 83%).
  Then commit the step, push-notify and stop with "/clear, then /next". Over 200k a typed `/next` is blocked before
  any model turn (with Remote Control on, where a block shows only in the local terminal, it gets a one-line reply
  and a push notification instead); `/next --force` skips the gate. The status line shows `CLEAR` at the same size.
- After the finish, `/clear` before the next plan.

## Worker unavailable

Exit 75 from `mk-exec`, from `--check` or from a run, means no key, a bad key, no balance or a rate limit. It also
covers `/mk-delegate` tasks outside a plan. Don't stop and don't retry:

1. Say the reason from the error line in one line: `Working on Claude: DeepSeek unavailable (<reason>).` For a missing
   or rejected key (`missing`, HTTP 401 or 403), add that a top-up won't fix it. Push-notify only when the output has a
   `mk-exec: NOTIFY` line (the first time of an outage); otherwise send none.
2. For the rest of this session, don't call `mk-exec` again. Plans keep their `[worker]` tags, so a new session (after
   `/clear`) checks again and uses DeepSeek once it works.
3. If `worker-mode status` says on, stop and ask the user to run `! worker-mode off`. Don't route around the hook.
4. Run `git status --porcelain`. A run that failed partway can leave unfinished edits in the repo. It started from a
   clean tree, so keep them aside with `git stash push -u -m "mk-exec partial: <plan>#<n>"`, say so, and check the tree
   is clean. Never discard them. If the tree is dirty and no run was started, stop and tell the user.
5. Do the step yourself in the main session, not in a subagent, limited to the step's files, with its tests and the
   same review. Commit with `Route: inline:worker unavailable`.

If the user says not to use the worker, do steps 2 to 5 without waiting for exit 75.

## Commit trailers

`Plan-Step` is the plan path relative to the repo root, plus `#<step>`. `Route` takes one value: `worker:<effort>`
with the effort `mk-exec` ran at, `inline:<reason>` with the reason from the step's tag or the one-line notice before
working inline, or `unplanned`. A commit covering several steps carries one `Plan-Step` line per step. The finish
commit (roadmap and memory, before the PR) adds `Plan-Done: <plan path>` above `Route: unplanned`.

## mk-exec internals

- How it runs: Bash with `run_in_background: true`, `mk-exec --effort <level> <repo> '<spec>'`; wait for the
  notification and read only the summary. No subagent is involved, so a step costs only the summary and the review.
  Delegate only a written plan step or exact spec, in a git repo with a clean tree. Exit codes: 0 review; 75 key,
  balance or rate problem (**Worker unavailable**, no retry); 2 setup (dirty tree, missing key); 124 timeout after 15 min,
  counts as a rejection. `[worker]` means `[worker:medium]`.
- Config: `~/.claude-worker` holds worker rules and permissions, no OAuth credentials, no user hooks or plugins. The
  worker loads the repo's own config (`CLAUDE.md`, `.claude/rules`, skills, agents, commands, project hooks), nothing
  from `~/.claude` and no MCP. A repo whose `.claude/settings.json` sets `ANTHROPIC_*` env or `apiKeyHelper` is
  refused (exit 2), since that could send the key elsewhere. Hooks shared with the main session see `MK_WORKER=1`;
  `worker-mode-guard` lets the worker edit.
- Worktrees: headless Claude Code refuses writes under any `.claude` directory, so a repo there (`~/.claude` itself)
  runs in a temporary worktree in `~/.cache/mk-worktrees/`. So does a repo holding a `.user-values.json` (deny rules
  don't stop an interpreter, and a gitignored file isn't in a worktree). The diff is applied back and the worktree
  removed; it is kept, with a message, if the apply fails. It is also kept when the worker leaves gitignored
  files that aren't tool caches, e.g. a build output like `dist/mksync`; a repo lists those in `.mk-disposable` (one
  pattern per line, `dist/` for a directory, else a glob on the repo-relative path), and `mk-cache-filter` drops them.
- Pruning: after each run `mk-exec` starts `mk-prune --apply` in the background. It removes kept worktrees older than
  7 days and `stream.jsonl` files older than 14 days that `metrics-archive` already holds at the same size;
  `meta.json`, `diff.patch` and `summary.txt` stay. `mk-prune [--days N]` alone is a dry run.
- Balance: the preflight stops at 0 (exit 75) and warns under `MK_BALANCE_WARN` (default `2.00`) with a
  `LOW BALANCE` line on stderr and in the summary.
- Logs: every run writes `~/.claude/state/mk-worker-logs/<ts>-<repo>/` with `stream.jsonl` (full transcript),
  `meta.json` (model, effort, exit, tokens, cost estimate, balance), `diff.patch` and `summary.txt`.
  `workflow-report [repo, default .] [--since DATE]` joins those with the orchestrator transcripts and git log.
- Worker mode: flag `~/.claude/state/worker-mode`, hook `~/.claude/hooks/worker-mode-guard.sh`.
- Commands: `/mk-delegate [--effort L] <task | step N of plan>` runs a task and reviews it; `/mk-check` verifies the
  key, isolation, worker mode and logs with a live test job.
- History: switched from OpenCode + Zen free models on 2026-10-28 after the free quota ran out mid-feature. The old
  setup (`oc-exec`, `mk-worker` agent) is in `~/.claude/attic/`; OpenCode stays installed, unused.
