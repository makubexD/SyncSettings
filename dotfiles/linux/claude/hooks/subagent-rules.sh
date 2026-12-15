#!/bin/bash
# SubagentStart hook: tells every subagent not to call the advisor (CLAUDE.md, Advisor).
# The text is fixed, so the payload on stdin is not parsed. Always exits 0.
cat >/dev/null 2>&1
printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"You are a subagent: never call the advisor."}}'
exit 0
