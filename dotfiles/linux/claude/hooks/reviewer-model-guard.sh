#!/usr/bin/env bash
# PreToolUse guard for Agent: reviews run on Opus, whatever the main model is.
# Denies an Agent call whose tool_input.subagent_type ends in code-reviewer, security-auditor
# or architecture-reviewer unless tool_input.model is "opus". With no model a subagent inherits
# the main model, so a missing model is denied too. Every other call, a bad payload or a
# missing field is allowed: no output, exit 0. It never exits non-zero.
input=$(cat)
kind=$(jq -r '.tool_input.subagent_type // "" | strings' <<<"$input" 2>/dev/null) || exit 0
[[ $kind =~ (code-reviewer|security-auditor|architecture-reviewer)$ ]] || exit 0
model=$(jq -r '.tool_input.model // "" | strings' <<<"$input" 2>/dev/null) || exit 0
[[ $model == opus ]] && exit 0

reason="Reviews run on Opus: $kind was spawned with model ${model:-unset}. spawn it again with model opus and effort high."
jq -n --arg r "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
exit 0
