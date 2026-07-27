# TASK

Put branch `{{BRANCH}}` — which implements issue #{{TASK_ID}}: {{ISSUE_TITLE}} — in front of a human reviewer as a pull request against `{{TARGET_BRANCH}}`.

The branch has already been pushed to `origin`. Your job is to describe the change well enough that a reviewer can judge it quickly, and to open or refresh the PR.

# CONTEXT

## Commits on this branch

!`git log {{TARGET_BRANCH}}..{{BRANCH}} --format="%h %s%n%b"`

## What changed

!`git diff --stat {{TARGET_BRANCH}}...{{BRANCH}}`

## The issue

!`gh issue view {{TASK_ID}}`

# EXECUTION

Existing pull request for this branch: {{EXISTING_PR}}

If that is `none`, create one:

```
gh pr create --base {{TARGET_BRANCH}} --head {{BRANCH}} --title "<title>" --body "<body>"
```

Otherwise the PR already exists and is coming back for another review round. Update it in place — keep the same PR number, never open a second PR for this branch:

```
gh pr edit {{EXISTING_PR}} --title "<title>" --body "<body>"
gh pr comment {{EXISTING_PR}} --body "<what changed since the last review round>"
```

## Title

One conventional-commit style line carrying the `RALPH,` marker, e.g. `feat: RALPH, add rate limiting to the ingest endpoint`. The pull request is squash-merged, so this title becomes the only commit on the base branch — the marker is what keeps agent-authored changes identifiable there. Nothing may precede the type.

## Body

Markdown, in this shape:

```
## What
<the change, in two or three sentences>

## Why
Closes #{{TASK_ID}}
<why the issue needed this, if the title does not already say it>

## How
<the approach, and any decision a reviewer might have made differently>

## Review notes
<what to look at closely: risky bits, trade-offs, anything you were unsure about, follow-up work you deliberately left out>

## Testing
<tests added or changed, plus the result of `npm run typecheck` and `npm run test`>
```

The body must contain the literal line `Closes #{{TASK_ID}}` so that merging the PR closes the issue.

Be honest in **Review notes**. A reviewer who finds a problem you knew about and did not mention will stop trusting the rest of the description.

## Reviewers

Reviewers to request: {{REVIEWERS}}

If that is not `none`, request each one with `gh pr edit <number> --add-reviewer <login>`. GitHub refuses a review request from the PR's own author, so if the request fails, leave the PR without a requested reviewer and carry on — that is not a failure of this task.

# SCOPE

Do not change any code. Do not merge the PR, close the issue, or approve your own work. A human reviews next, and the orchestrator picks up their verdict.

Once the PR is open and its description is up to date, output <promise>COMPLETE</promise>.
