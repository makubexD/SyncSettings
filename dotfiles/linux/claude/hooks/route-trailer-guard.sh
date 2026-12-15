#!/bin/bash
# PreToolUse(Bash) hook: denies a git commit whose message is written inline (-m,
# --message, or -F - fed by a heredoc) without a "Route: worker:<effort>|inline:<reason>|
# unplanned" line. -F <file>, --no-edit, -C/-c, an editor commit and a merge in progress
# pass. Only a real git command counts, not one inside a quoted string or a heredoc body.
# Always exits 0 and fails open.
input=$(cat) || exit 0
[[ $input == *git* ]] || exit 0

printf '%s' "$input" | python3 -I -c '
import codecs, json, os, re, shlex, subprocess, sys

PUNCT = "();<>|&\n"
ROUTE = re.compile(r"^Route: (worker:(?:low|medium|high)|inline:[ \t]*(\S[^\n]*?)|unplanned)[ \t]*$", re.M)
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?[ \t]*\\?([\x27\x22]?)(\w+)\1")
ANSI_C = re.compile(r"\$\x27((?:[^\x27\\]|\\.)*)\x27")


def pull_heredocs(command):
    """Replace each terminated heredoc with a placeholder; return the text and bodies."""
    bodies, out = [], []
    lines = command.split("\n")
    missing = set()
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        for match in list(HEREDOC.finditer(line)):
            if match[2] in missing:
                continue
            end = next((j for j in range(i, len(lines)) if lines[j].strip() == match[2]), None)
            if end is None:
                missing.add(match[2])
                continue
            line = line.replace(match[0], " __HD%d__ " % len(bodies), 1)
            bodies.append("\n".join(x.lstrip("\t") for x in lines[i:end]))
            i = end + 1
        out.append(line)
    return "\n".join(out), bodies


def lex_of(text):
    lex = shlex.shlex(text, posix=True, punctuation_chars=PUNCT)
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = ""
    return lex


def commands(text):
    """Split into simple commands, redirects dropped."""
    text = re.sub(r"(?m)^[ \t]*#.*$", "", text.replace("\\\n", " "))
    text = ANSI_C.sub(lambda m: shlex.quote(codecs.decode(m[1], "unicode_escape", "ignore")), text)
    try:
        tokens = list(lex_of(text))
    except ValueError:
        tokens = list(lex_of(re.sub(r"[ \t]#.*$", "", text, flags=re.M)))
    words, skip = [], False
    for token in tokens:
        if token and set(token) <= set(PUNCT):
            if "<" in token or ">" in token:
                skip = True
                continue
            yield words
            words, skip = [], False
        elif skip:
            skip = False
        else:
            words.append(token)
    yield words


def commit_args(words):
    """(directory, arguments) when the command is a git commit, else None."""
    i = 0
    while i < len(words) and (
        re.match(r"\w+=", words[i])
        or words[i] in ("rtk", "bypass", "command", "env", "time", "sudo", "then", "do", "else", "{", "!",
                          "if", "elif", "while", "until", "nice", "exec", "nohup")
    ):
        i += 1
    if i + 1 < len(words) and words[i] == "timeout":
        i += 2
    if i >= len(words) or os.path.basename(words[i]) != "git":
        return None
    i += 1
    directory = ""
    while i < len(words) and words[i].startswith("-"):
        if words[i] in ("-C", "-c", "--git-dir", "--work-tree"):
            if words[i] == "-C" and i + 1 < len(words):
                directory = os.path.join(directory, os.path.expanduser(words[i + 1]))
            i += 1
        i += 1
    if i >= len(words):
        return None
    if words[i] != "commit":
        alias = subprocess.run(["git", "config", "--get", "alias." + words[i]],
                               capture_output=True, text=True, timeout=3).stdout.split()
        if not alias or alias[0] != "commit":
            return None
    return directory, words[i + 1:]


def inline_message(args, bodies):
    """The message written in the command, or None when there is none to check."""
    messages, trailers, source = [], [], None
    it = iter(args)
    for arg in it:
        if arg == "--":
            break
        if arg.startswith("--"):
            name, eq, value = arg.partition("=")
            if name in ("--message", "--file", "--trailer"):
                value = value if eq else next(it, "")
                if name == "--message":
                    messages.append(value)
                elif name == "--file":
                    source = value
                else:
                    trailers.append(re.sub(r"^Route\s*[:=]\s*", "Route: ", value))
        elif arg.startswith("-") and len(arg) > 1:
            for n, flag in enumerate(arg[1:], 1):
                if flag in "mFCct":
                    value = arg[n + 1:] or next(it, "")
                    if flag == "m":
                        messages.append(value)
                    elif flag == "F":
                        source = value
                    break
                if flag in "Su":
                    break
    expand = lambda text: re.sub(r"__HD(\d+)__", lambda m: bodies[int(m[1])], text)
    if source in ("/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"):
        source = "-"
    if source == "-":
        fed = [a for a in args if re.fullmatch(r"__HD\d+__", a)]
        if not fed:
            return None
        messages = fed
    elif source is not None or not messages:
        return None
    return expand("\n\n".join(messages) + ("\n\n" if messages and trailers else "") + "\n".join(trailers))


def route_problem(message):
    """None when the last paragraph holds a valid Route trailer, else why not."""
    found = ROUTE.search(message.rstrip().split("\n\n")[-1])
    if not found:
        return "has no valid Route: line in its last paragraph"
    reason = found[2]
    if reason and ("$" in reason or "`" in reason):
        return "has a $ or backtick in its Route reason"
    if reason and re.match(r"(?i)\s*(worker|mk-exec)", reason) and reason != "worker unavailable":
        return "spells the worker-off reason wrongly"
    return None


def merging(directory):
    return subprocess.run(
        ["git", "-C", directory or ".", "rev-parse", "-q", "--verify", "MERGE_HEAD"],
        capture_output=True, timeout=3,
    ).returncode == 0


payload = json.load(sys.stdin)
if payload.get("tool_name") != "Bash":
    sys.exit(0)
command = payload["tool_input"]["command"]
if len(command) > 200000:
    sys.exit(0)
text, bodies = pull_heredocs(command)
cwd = payload.get("cwd") or "."
for words in commands(text):
    if len(words) > 1 and words[0] in ("cd", "pushd"):
        cwd = os.path.join(cwd, os.path.expanduser(words[1]))
        continue
    found = commit_args(words)
    if not found:
        continue
    message = inline_message(found[1], bodies)
    problem = None if message is None else route_problem(message)
    if problem is None:
        continue
    if merging(os.path.join(cwd, found[0])):
        continue
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason":
            "This git commit " + problem + ". Make the last paragraph of the message, above "
            "Co-Authored-By, hold: Route: worker:<low|medium|high> | inline:<reason> | unplanned. "
            "Worker off for any reason is exactly: Route: inline:worker unavailable. "
            "Write the line literally (no $(...) or variable), or use -F <file>.",
    }}))
    break
' 2>/dev/null
exit 0
