# TASK

A human reviewed pull request #{{PR_NUMBER}} for issue #{{TASK_ID}} and requested changes. Address that feedback on branch `{{BRANCH}}`.

# REVIEW FEEDBACK

Everything the reviewer wrote on the PR, including feedback from earlier review rounds:

<feedback>
{{FEEDBACK}}
</feedback>

# CONTEXT

## Commits already on this branch

!`git log {{TARGET_BRANCH}}..{{BRANCH}} --oneline`

## Current state of the change

!`git diff {{TARGET_BRANCH}}...{{BRANCH}}`

# EXECUTION

1. **Work out what is still outstanding.** Some feedback may already be addressed by a later commit. Check the commits and the diff above before touching anything, and skip whatever is already done.
2. **For each remaining point, decide.** Apply it if the reviewer is right. If you disagree, or the point is out of scope for this issue, leave the code as it is and say so in your reply — with your reasoning. Never silently ignore a point.
3. **Change as little as possible.** Make the smallest change that satisfies each point. Do not refactor unrelated code, and do not expand the scope of the issue while you are in here.
4. Run `npm run typecheck` and `npm run test` before committing.
5. Commit with a subject of the form `<type>: RALPH, <what changed>` — a conventional commit, with `RALPH,` marking it as agent-authored, e.g. `fix: RALPH, validate the empty-cart case the reviewer flagged`. Use the type that fits what you changed in response, usually `fix` or `refactor`. Nothing may precede the type. Name the feedback each commit addresses.

Follow the coding standards in @.sandcastle/CODING_STANDARDS.md.

# REPLY

Post one comment on the PR that walks the reviewer through your response, point by point — what you changed, and what you deliberately did not change and why:

```
gh pr comment {{PR_NUMBER}} --body "<summary>"
```

Keep it factual and specific. Reference commits or files so the reviewer can jump straight to each change.

# SCOPE

Do not merge the PR, close the issue, or approve your own work. The orchestrator pushes your commits and re-requests review; the same human decides again.

Once every point is either addressed or answered, output <promise>COMPLETE</promise>.
