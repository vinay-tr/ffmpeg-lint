#!/usr/bin/env bash
# Creates vinay-tr/ffmpeg-lint on GitHub: repo, push, topics, issues, v1.0.0 release.
# Needs git and gh, logged in as vinay-tr. Run once. DRY_RUN=1 only prints the commands.
set -euo pipefail
cd "$(dirname "$0")"

repo=vinay-tr/ffmpeg-lint
tag=v1.0.0

run() {
  if [ "${DRY_RUN:-}" ]; then
    printf '+'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
[ "$(git branch --show-current)" = main ] || { echo "switch to main first" >&2; exit 1; }
if [ -z "${DRY_RUN:-}" ]; then
  user=$(gh api user --jq .login)
  [ "$user" = vinay-tr ] || { echo "gh is logged in as $user, not vinay-tr" >&2; exit 1; }
fi
npm test

run gh repo create "$repo" --public --source . --remote origin --push \
  --description "Static linter for ffmpeg commands in shell scripts. Never runs your command."
run gh repo edit "$repo" --add-topic ffmpeg --add-topic linter --add-topic shell \
  --add-topic video --add-topic static-analysis --add-topic cli
# SECURITY.md sends reporters here.
run gh api --method PUT "repos/$repo/private-vulnerability-reporting"

# One issue per "## " section of ISSUES.md.
title=
body=
create_issue() {
  [ -z "$title" ] || run gh issue create --repo "$repo" --title "$title" --body "$body" </dev/null
}
while IFS= read -r line || [ -n "$line" ]; do
  if [[ $line == '## '* ]]; then
    create_issue
    title=${line#'## '}
    body=
  else
    body+=$line$'\n'
  fi
done < ISSUES.md
create_issue

run gh release create "$tag" --repo "$repo" --target main --title "$tag" \
  --notes "First release: 36 rules, each proven against ffmpeg 9.0.1 with --smoke."
