@RTK.md

# CLAUDE.md

Global guidance for Claude Code. Claude plans and reviews; subagents do broad, parallel or mechanical work. The
orchestrator holds the architecture and interrogates every result.

## Token levers

1. **RTK**: shell output is proxied through `rtk` (hook-driven, see @RTK.md). Don't bypass it with raw commands.
2. **context-mode**: to analyze, filter, count, parse or aggregate data, run code over it in the sandbox
   (`ctx_execute`, `ctx_execute_file`, `ctx_batch_execute`) and print only the answer. Never read a large payload
   into the conversation to compute over it by hand. File writes use Write/Edit. Read files and diffs with Bash
   (RTK trims them) or Read; a `ctx_execute` that only prints a file or diff saves nothing, and a hook denies it.

## Working model

- The main session runs on Sonnet at medium effort. It plans, makes architectural decisions and reviews delegated
  work.
- To locate code (a file, a definition, a call site), spawn `scout` (Haiku, read-only). Explore is only for a broad
  sweep. Independent parallel work goes to subagents (Plan, general-purpose, the agent-skills personas). Their
  results are claims: check correctness, design and assumptions before accepting.
- Reviews of plans and implementations run on Opus: spawn the reviewer with `model: opus`, `effort: high` (a hook
  denies any other model). Use the repo's installed `.claude/agents/*code-reviewer.md` first (and its
  `*security-auditor.md` when the diff is security-relevant); else the `agent-skills:code-reviewer` and
  `security-auditor` agents, or the built-in `/code-review` and `/security-review`.
- Model choice: correctness > design quality > cost; cost is a tie-breaker.
- User-facing work (UI, copy, API design) gets the hardest review.

## Advisor

The advisor is Opus. Consult it at three points: before committing a plan file, after two failed attempts at the
same error, and before a plan's finish. Never for a lookup or a mechanical step.
These points are for the main session only. A subagent, reviewers and security auditors included, never calls the
advisor.

## Effort routing

Default to medium and move deliberately; never pay high effort for mechanical work.

| effort    | use for |
|---        |---      |
| low       | mechanical, clear-spec implementation, formatting, bulk edits/migrations |
| medium    | DEFAULT: routine implementation, searches, straightforward fixes |
| high      | debugging, design, reviews, cross-cutting refactors |
| xhigh/max | adversarial verification, judge panels, gnarly root-cause analysis |

If output misses the bar, raise effort one tier before switching models. Standing permission: do not ask.

## Delegation reports

Every subagent spawn must emit a visible one-line report at spawn time. Never spawn silently.

⏵ <agent-type> (<model>, <effort> effort): <task in ≤10 words>

- `<model>` and `<effort>` are effective values. If inherited, still state them and append
  `inherited`, e.g. `(sonnet-5.5 inherited, medium effort)`.
- Example: `⏵ scout (haiku-5.5, low effort): locate auth middleware call sites`.

Workflow format (per phase, not per agent; a 30-agent fan-out is 2-4 lines):

⏵ Workflow <name>:
  ⏵ <Phase>: <N> agents, <model>, <effort> effort — <what this phase does>

- Use `~N` for dynamic counts. If a phase mixes models/efforts, list the dominant one and note
  exceptions inline. These lines are the greppable audit trail; keep the templates exact.
