# CLI Skill Routing

The `cli` skill is this project's standard for its command-line interface, existing or planned.
Load that skill in full before you add, rename, or change a command, an option, help text, output,
or an exit code, and before you design or audit one. Do it when the task never says "CLI", whichever files the
change touches, and again after a long conversation was summarized. A command change is done when
the `cli-auditor` agent, or the skill's `references/auditor.md` run as a separate step, has
reviewed it.
