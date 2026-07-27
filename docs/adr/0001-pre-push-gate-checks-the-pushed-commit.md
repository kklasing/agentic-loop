# The pre-push Gate checks the pushed commit, not the working tree

The Harness pushes on the host, from the repo root, on a branch that is not
checked out there — the commits were made by an agent in a Sandbox whose worktree
is somewhere else entirely. A conventional pre-push hook runs the Gate against
whatever happens to be in the working tree, which here is the wrong code: it can
pass while publishing a broken branch, and it can fail because of a human's
unrelated uncommitted edits, aborting a Run that had already done all its work.

So the hook reads the refs git hands it on stdin, checks out each pushed commit
into a detached temporary worktree, links in `node_modules`, and runs the Gate
there. One hook, no exemptions, and it validates exactly what is about to reach
origin.

## Considered Options

- **Bypass the hook in `pushBranch` (`git push --no-verify`)**, leaving the hook
  for humans and CI as the only Gate on agent output. Rejected: it makes the
  Harness — the source of nearly every commit — the one thing not gated.
- **Push from the Issue's worktree** so a plain working-tree hook is correct.
  Rejected: Sandcastle owns the worktree path and does not surface it to
  `pushBranch`, so it means threading state through the Harness for an outcome
  the stdin approach gets without it.

## Consequences

- A refused push is not a dead end. `main.mts` wraps each Issue's pipeline in
  `Promise.allSettled`, so only that Issue fails, and because no Pull Request was
  opened, the next Run re-plans the same Issue and the agent gets another attempt.
- `pushBranch`'s error message can no longer assume a rejection means origin has
  diverged; the Gate is now the other possible cause.
- Runs working N Issues in parallel fire N hooks at once, each with its own
  temporary worktree running `tsc` and `vitest` on the host.
