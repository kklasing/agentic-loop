# agentic-loop

A Sandcastle harness that works GitHub issues in parallel sandboxes and puts the
result up as a pull request for a human to review.

## The loop

Each iteration of `.sandcastle/main.mts` runs five phases:

| Phase                   | What happens                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 · Reconcile           | Reads every open PR on a `sandcastle/` branch and acts on the human's verdict: approved → merge and close the issue, changes requested → revise and ask again, pending → leave alone |
| 1 · Plan                | Builds a dependency graph over open `ready-for-agent` issues and picks the ones that can be worked in parallel right now                                 |
| 2 · Execute + Review    | Per issue, in its own sandbox: implementer, then a reviewer pass over the same branch                                                                    |
| 3 · Open PR             | Pushes the branch and opens (or refreshes) a pull request describing the change                                                                          |
| 4 · Wait                | Nothing left to plan but PRs still out for review — poll until a verdict lands                                                                           |

Nothing merges without a human verdict. Only issues labelled `ready-for-agent`
are ever picked up.

## Running it

```sh
npm run sandcastle
```

That goes through `.sandcastle/run.sh`, which preflights the environment (node,
git, gh, podman, `.sandcastle/.env`, gh auth, a running podman machine) and then
holds an exclusive lock for the duration of the run. A second invocation while
one is working exits 0 without starting — two concurrent runs would both plan
the same issue and then fight over the same branch and worktree.

The lock is a BSD advisory lock held by the process, not a PID file, so a killed
or crashed run releases it immediately. There is nothing to clean up.

### First-time setup

```sh
cp .sandcastle/.env.example .sandcastle/.env   # then fill it in
```

`GH_TOKEN` needs Issues and Pull requests read/write. Pushing, merging and
closing issues all happen on the host with your own `git` and `gh` credentials,
not with that token — see the notes in `.env.example` about giving the agent its
own identity if you want to use GitHub's native Approve button.

### Approving and rejecting work

GitHub refuses to let you approve a pull request you authored yourself, so when
the loop and you share one token, drive it with labels instead:

| Label                          | Effect                                          |
| ------------------------------ | ----------------------------------------------- |
| `sandcastle:approved`          | Merge the PR and close its issue                |
| `sandcastle:changes-requested` | Revise the branch, then ask for review again     |

Both are created automatically on start-up. Labels take precedence over the
native review decision and are cleared once acted on. With a separate machine
identity authoring the PRs, the Approve / Request changes buttons work and the
labels are never needed.

### On a schedule

`.sandcastle/launchd/io.sunbytes.agentic-loop.plist` runs the loop every 15
minutes so new issues get picked up and approved PRs get merged unattended:

```sh
npm run schedule:install
```

| Command                     | What it does                                                         |
| --------------------------- | -------------------------------------------------------------------- |
| `npm run sandcastle`        | Run once now, or exit quietly if a run is already in progress        |
| `npm run schedule:install`  | Copy the plist and load the job — re-run it to apply plist edits     |
| `npm run schedule:run-now`  | Trigger a run immediately instead of waiting for the interval        |
| `npm run schedule:status`   | Job state, run count and last exit code                              |
| `npm run schedule:logs`     | Follow `.sandcastle/logs/launchd.log`                                |
| `npm run schedule:uninstall`| Unload the job and remove the installed plist                        |

Installing does not start a run — the job waits for its first interval, so
loading it never immediately spends tokens or opens pull requests. Reinstalling
unloads first, so it doubles as the reload after editing the plist (which resets
the run counter). The plist pins absolute paths, so revisit its `PATH` after a
node upgrade.

Scheduled runs set `SANDCASTLE_REVIEW_WAIT_MINUTES=0`: the schedule is the poll,
so a run exits as soon as it runs out of work rather than holding the lock while
it waits on a reviewer.
