# Wizard Skill Routing

The `wizard` skill is this project's standard for an interactive setup wizard, existing or planned.
Load that skill in full before you add or change a wizard question, a step, an interactive terminal
prompt, the review, or the prompt layer, and before you design or audit one. Do it when the task never says "wizard", whichever files
the change touches, and again after a long conversation was summarized. A wizard change is done
when the `wizard-auditor` agent, or the skill's `references/auditor.md` run as a separate step, has
reviewed it.
