# TASK

Pull request #{{PR_NUMBER}} for branch `{{BRANCH}}` has been approved by a human reviewer, but it conflicts with `{{TARGET_BRANCH}}` and cannot be merged. Resolve the conflicts on this branch.

# CONTEXT

## Commits on this branch

!`git log {{TARGET_BRANCH}}..{{BRANCH}} --oneline`

## What this branch changes

!`git diff --stat {{TARGET_BRANCH}}...{{BRANCH}}`

# EXECUTION

1. Run `git merge {{TARGET_BRANCH}} --no-edit`
2. For each conflict, read both sides and resolve it so that the behaviour **both** sides intended survives. Never resolve a conflict by discarding the other side's change wholesale.
3. `git add` the resolved files and complete the merge.
4. Run `npm run typecheck` and `npm run test`. Fix anything the merge broke.
5. Commit the resolution with a subject of the form `chore: RALPH, <what changed>` — a conventional commit, with `RALPH,` marking it as agent-authored, e.g. `chore: RALPH, merge {{TARGET_BRANCH}} and resolve conflicts`. Nothing may precede the type. In the body, list which files conflicted and how you resolved each one.

# SCOPE

Resolve conflicts only. This is not the moment to change behaviour, refactor, or act on review feedback — a human already approved this branch's content, and that approval must keep referring to the same change.

Do not merge the pull request and do not push. The orchestrator pushes the branch and merges the PR once you are done.

Once the branch merges cleanly and the tests pass, output <promise>COMPLETE</promise>.
