#!/bin/sh
#
# Supervisor loop for Sandcastle.
#
# Runs the loop, waits, runs it again — forever — so new ready-for-agent issues
# get picked up and approved pull requests get merged without anyone starting a
# run by hand.
#
# Two locks, each guarding something different:
#
#   .sandcastle/.supervisor.lock  held for this script's entire lifetime, so a
#                                 second supervisor exits instead of doubling
#                                 the schedule.
#   .sandcastle/.loop.lock        taken by run.sh per run, so a manual
#                                 `npm run sandcastle` during an active cycle
#                                 is refused rather than racing it.
#
# Both are BSD advisory locks held by a live process, not PID files, so nothing
# goes stale if this script is killed.
#
# Usage:
#   npm run loop                     # every 15 minutes, in the foreground
#   npm run loop -- 300              # every 5 minutes
#   npm run loop:detached            # in the background, logging to a file
#   npm run loop:stop                # stop a detached supervisor
#
# Or directly, which is all those scripts do:
#   .sandcastle/loop.sh [interval-seconds]
#   SANDCASTLE_INTERVAL_SECONDS=60 .sandcastle/loop.sh
#   nohup .sandcastle/loop.sh > .sandcastle/logs/loop.log 2>&1 &
#
# Ctrl-C stops it in the foreground.

set -eu

REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$REPO_ROOT"

INTERVAL=${1:-${SANDCASTLE_INTERVAL_SECONDS:-900}}

case $INTERVAL in
  '' | *[!0-9]*) echo "sandcastle: interval must be whole seconds, got '$INTERVAL'" >&2; exit 1 ;;
esac

# The supervisor is the poll, so an individual run must not sit waiting on a
# human reviewer — it would hold run.sh's lock and stop the next cycle from
# picking up new issues. An explicit value in the environment still wins.
: "${SANDCASTLE_REVIEW_WAIT_MINUTES:=0}"
export SANDCASTLE_REVIEW_WAIT_MINUTES

# Holding the lock on a file descriptor keeps it for as long as this shell
# lives, and the kernel drops it the moment the shell dies.
exec 9>>"$REPO_ROOT/.sandcastle/.supervisor.lock"

if ! lockf -t 0 9; then
  echo "sandcastle: the supervisor is already running — nothing to do"
  exit 0
fi

# The sleep runs in the background and is waited on, because a shell defers
# traps until the foreground child finishes: a plain `sleep 900` would make a
# stop signal take up to fifteen minutes to be noticed. `wait` is interrupted
# by a signal, so the trap fires straight away and takes the sleep down with it.
#
# A signal arriving during an actual run is still deferred until that run
# finishes, which is deliberate — abandoning a run mid-flight would orphan
# containers and worktrees.
SLEEP_PID=''
trap 'if [ -n "$SLEEP_PID" ]; then kill "$SLEEP_PID" 2>/dev/null || true; fi
      echo; echo "sandcastle: supervisor stopped"; exit 0' INT TERM

echo "sandcastle: supervising, one run every ${INTERVAL}s (Ctrl-C to stop)"

while :; do
  echo
  echo "── $(date '+%Y-%m-%d %H:%M:%S') · starting run"

  # `9>&-` closes the lock descriptor for the child. Without it every child —
  # the run, node, the agents — inherits fd 9 and therefore the lock, so an
  # orphan outliving this shell would keep the next supervisor locked out.
  #
  # A failed run must not kill the supervisor: the next cycle is the retry.
  STATUS=0
  "$REPO_ROOT/.sandcastle/run.sh" 9>&- || STATUS=$?
  [ "$STATUS" -eq 0 ] || echo "sandcastle: run exited $STATUS — carrying on"

  echo "── $(date '+%Y-%m-%d %H:%M:%S') · sleeping ${INTERVAL}s"
  sleep "$INTERVAL" 9>&- &
  SLEEP_PID=$!
  wait "$SLEEP_PID" || true
  SLEEP_PID=''
done
