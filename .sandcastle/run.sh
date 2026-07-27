#!/bin/sh
#
# Guarded entry point for the Sandcastle loop.
#
# Holds an exclusive lock for the duration of the run, so a second invocation —
# a scheduled run firing while the previous one is still working, or someone
# starting one by hand — exits immediately instead of racing it. Two concurrent
# runs would both plan the same ready-for-agent issue (neither has a pull
# request yet, so the in-review filter cannot help), then fight over the same
# sandcastle/issue-N branch and its reused worktree.
#
# The lock is a BSD advisory lock held by the process, not a PID file, so the
# kernel releases it if the run is killed or crashes. There is no stale lock to
# clean up.
#
# Usage:
#   .sandcastle/run.sh            # run now, or exit quietly if one is running
#
# Exits 0 when it declines to start, so a scheduler does not log a skipped run
# as a failure.

set -eu

REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$REPO_ROOT"

LOCK_FILE="$REPO_ROOT/.sandcastle/.loop.lock"
ENTRY_POINT="$REPO_ROOT/.sandcastle/main.mts"

# launchd starts jobs with a minimal PATH, and node lives under nvm rather than
# in a system directory. The plist sets PATH explicitly; this is the safety net
# for when a node upgrade moves it.
if ! command -v node >/dev/null 2>&1; then
  for candidate in "$HOME"/.nvm/versions/node/*/bin; do
    if [ -x "$candidate/node" ]; then
      PATH="$candidate:$PATH"
      export PATH
    fi
  done
fi

PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export PATH

fail() {
  echo "sandcastle: $1" >&2
  exit 1
}

# Fail loudly and specifically rather than letting an agent run start and die
# halfway through. Under a scheduler these messages are the only diagnosis.
for tool in node git gh podman lockf; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not on PATH ($PATH)"
done

# Node runs .mts directly from v23.6 on — no tsx, no npx, nothing to download
# at start-up.
NODE_MAJOR=$(node --version | sed 's/^v\([0-9]*\).*/\1/')
[ "$NODE_MAJOR" -ge 23 ] || fail "node $(node --version) cannot run .mts directly — node 23+ required"

[ -f "$REPO_ROOT/.sandcastle/.env" ] || fail "missing .sandcastle/.env — copy .env.example and fill it in"

# gh reads its token from the macOS keychain, which a background job can only
# reach while the login session is unlocked.
gh auth status >/dev/null 2>&1 || fail "gh is not authenticated (or the keychain is locked)"

# podman on macOS runs in a VM. Sandcastle cannot create a sandbox without it.
podman machine list --format '{{.Running}}' 2>/dev/null | grep -q true \
  || fail "no podman machine is running — start one with 'podman machine start'"

# `|| STATUS=$?` rather than `if ! lockf`, because `!` collapses the exit status
# to 0 or 1 and the exact code is the whole point here.
STATUS=0
lockf -t 0 -k "$LOCK_FILE" node "$ENTRY_POINT" || STATUS=$?

# 75 is EX_TEMPFAIL: the lock is held, so a run is already in progress.
if [ "$STATUS" -eq 75 ]; then
  echo "sandcastle: a run is already in progress — skipping this one"
  exit 0
fi

exit "$STATUS"
