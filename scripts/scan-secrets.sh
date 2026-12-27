#!/bin/sh
# Scans the whole history of the given commits (HEAD by default) for secrets.
# The pre-push hook and CI both run this file, so they can't disagree.
set -eu

if ! command -v gitleaks >/dev/null 2>&1; then
  cat >&2 <<'MSG'
gitleaks is not installed, so the secret scan can't run.
  macOS:       brew install gitleaks
  Linux, WSL:  download it from https://github.com/gitleaks/gitleaks/releases
               and put it on your PATH
Then try again.
MSG
  exit 1
fi

[ "$#" -gt 0 ] || set -- HEAD

for rev in "$@"; do
  # gitleaks exits 0 when git can't find the revision, so check it first.
  commit=$(git rev-parse --verify --quiet --end-of-options "$rev^{commit}") || {
    echo "Secret scan: '$rev' is not a commit in this repository." >&2
    exit 1
  }
  # Git leaves merge commits out of a log diff unless told otherwise. The other options
  # undo personal git settings and attributes that hide changes from gitleaks, which would
  # then report a clean scan.
  # --redact keeps a found secret out of the terminal and the public CI log.
  # gitleaks' own --no-color matters too: its coloured output shows the text around a match,
  # which can hold a second secret.
  gitleaks git --no-banner --no-color --redact --verbose \
    --log-opts="--root --diff-merges=first-parent --no-color --no-show-signature --no-ext-diff --no-textconv --text $commit" . || {
    echo "Secret scan failed. If it found a secret, remove it from the commit that added it, not in a new one." >&2
    exit 1
  }
done
