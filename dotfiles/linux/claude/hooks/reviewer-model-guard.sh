#!/usr/bin/env bash
# PreToolUse guard for Agent. Two rules, both about which model a subagent runs on:
# 1. Reviews run on Opus, whatever the main model is. Denies a call whose
#    tool_input.subagent_type ends in code-reviewer, security-auditor or architecture-reviewer
#    unless tool_input.model is "opus". With no model a subagent inherits the main model,
#    so a missing model is denied too.
# 2. A general-purpose subagent (type general-purpose, claude, or none) must name its model,
#    and "opus" needs a line "Opus-justified: <reason>" in its prompt. Opus stays for reviews
#    and for work that names a reason; an inherited or default Opus is what this stops.
# Every other call, a bad payload or a missing field is allowed: no output, exit 0.
# It never exits non-zero.
input=$(cat)
kind=$(jq -r '.tool_input.subagent_type // "" | strings' <<<"$input" 2>/dev/null) || exit 0
model=$(jq -r '.tool_input.model // "" | strings' <<<"$input" 2>/dev/null) || exit 0

deny() {
    jq -n --arg r "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
    exit 0
}

if [[ -z $kind || $kind == general-purpose || $kind == claude ]]; then
    [[ $(jq -r '[(.tool_input | type), (.tool_input.subagent_type | type)] | join(",")' <<<"$input" 2>/dev/null) =~ ^object,(null|string)$ ]] || exit 0
    [[ -n $model ]] || deny "A general-purpose subagent must name its model: spawn it again with model sonnet (haiku for a plain lookup). Opus only for a review (use a reviewer type) or with an 'Opus-justified: <reason>' line in the prompt."
    if [[ $model == opus ]]; then
        prompt=$(jq -r '.tool_input.prompt // "" | strings' <<<"$input" 2>/dev/null) || exit 0
        [[ $prompt == *'Opus-justified:'* ]] || deny "A general-purpose subagent on Opus needs an 'Opus-justified: <reason>' line in its prompt, or model sonnet. Reviews go to a reviewer type."
    fi
    exit 0
fi

[[ $kind =~ (code-reviewer|security-auditor|architecture-reviewer)$ ]] || exit 0
[[ $model == opus ]] && exit 0

reason="Reviews run on Opus: $kind was spawned with model ${model:-unset}. spawn it again with model opus and the effort its review tier gives (skills/next/SKILL.md, Review tiers)."
jq -n --arg r "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
exit 0
