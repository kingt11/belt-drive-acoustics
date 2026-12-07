#!/usr/bin/env bash
# Leak guard: fail if any tracked/staged file (or commit metadata) matches a private pattern.
# Patterns come from either or both of:
#   .private-patterns        gitignored file, one extended regex per line (# comments ok)
#   PRIVATE_PATTERNS env var one extended regex; use | between terms (e.g. 'name|VIN|email')
#
#   scripts/check_private.sh            # scan staged files (pre-commit hook mode)
#   scripts/check_private.sh --all      # scan all tracked files + commit log
#
# Install as a hook:  ln -s ../../scripts/check_private.sh .git/hooks/pre-commit
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
pfile="$root/.private-patterns"

# Build a pattern list without comments/blank lines.
patterns="$(mktemp)"
trap 'rm -f "$patterns"' EXIT
[[ -s "$pfile" ]] && { grep -vE '^\s*(#|$)' "$pfile" >> "$patterns" || true; }
[[ -n "${PRIVATE_PATTERNS:-}" ]] && printf '%s\n' "$PRIVATE_PATTERNS" >> "$patterns"
if [[ ! -s "$patterns" ]]; then
    echo "check_private: no patterns (.private-patterns or PRIVATE_PATTERNS); nothing checked" >&2
    exit 0
fi

status=0
if [[ "${1:-}" == "--all" ]]; then
    files=$(git ls-files)
    if git rev-parse --verify -q HEAD >/dev/null; then
        if git log --format='%an %ae %cn %ce%n%B' | grep -nEf "$patterns" >&2; then
            echo "check_private: private pattern found in commit metadata/messages" >&2
            status=1
        fi
    fi
    # Branch names too.
    if git branch -a --format='%(refname:short)' | grep -nEf "$patterns" >&2; then
        echo "check_private: private pattern found in a branch name" >&2
        status=1
    fi
else
    files=$(git diff --cached --name-only --diff-filter=ACMR)
fi

# File names and contents.
for f in $files; do
    [[ "$f" == ".private-patterns" ]] && { echo "check_private: .private-patterns is tracked!" >&2; status=1; continue; }
    if echo "$f" | grep -qEf "$patterns"; then
        echo "check_private: private pattern in file name: $f" >&2; status=1
    fi
    if [[ "${1:-}" == "--all" ]]; then
        content_cmd=(cat -- "$f")
    else
        content_cmd=(git show ":$f")
    fi
    if "${content_cmd[@]}" 2>/dev/null | grep -nIEf "$patterns" | sed "s|^|$f:|" >&2; then
        status=1
    fi
done

if [[ $status -ne 0 ]]; then
    echo "check_private: FAILED - remove the private text above before committing." >&2
fi
exit $status
