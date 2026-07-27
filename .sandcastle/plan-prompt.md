# ISSUES

Here are the open issues in the repo:

<issues-json>

!`gh issue list --state open --label ready-for-agent --limit 100 --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`

</issues-json>

The query above only returns issues carrying the `ready-for-agent` label, which is this repo's signal that an issue is fully specified and safe to hand to an agent. Everything still being triaged, waiting on the reporter, or earmarked for a human is deliberately absent.

If the list is empty, there is simply nothing ready for you — that is a normal outcome, not a problem to work around. Do not go looking for other issues.

# ALREADY IN REVIEW

These issues already have an open pull request — either waiting on a human reviewer or being revised after review:

{{ISSUES_IN_REVIEW}}

They are out of scope for this plan. The orchestrator is already tracking them, and re-planning one would fight it for the branch.

# TASK

Analyze the open issues and build a dependency graph. Ignore every issue listed under ALREADY IN REVIEW. For each issue, determine whether it **blocks** or **is blocked by** any other open issue.

An issue B is **blocked by** issue A if:

- B requires code or infrastructure that A introduces
- B and A modify overlapping files or modules, making concurrent work likely to produce merge conflicts
- B's requirements depend on a decision or API shape that A will establish

An issue is **unblocked** if it has zero blocking dependencies on other open issues.

Issues under review still block. Their code is not on `{{TARGET_BRANCH}}` until a human approves and the pull request merges, so an issue that depends on one of them is blocked — even though the work looks done.

For each unblocked issue, assign a branch name using the exact format `sandcastle/issue-{id}` (no slug or other suffix). This must be deterministic so that re-planning the same issue always produces the same branch name and accumulated progress is preserved.

# OUTPUT

Output your plan as a JSON object wrapped in `<plan>` tags:

<plan>
{"issues": [{"id": "42", "title": "Fix auth bug", "branch": "sandcastle/issue-42"}]}
</plan>

Include only unblocked issues, and never an issue listed under ALREADY IN REVIEW.

If every remaining issue is blocked by an issue that is under review, output an empty plan: `<plan>{"issues": []}</plan>`. The orchestrator will wait for the reviewer rather than start work on top of code that may still change. Only when issues are blocked purely among themselves — with nothing under review — should you include the single highest-priority candidate (the one with the fewest or weakest dependencies) to break the deadlock.

Always emit the `<plan>` tags, even when there is nothing to do. If there are no issues to work on at all, output `<plan>{"issues": []}</plan>` so the run can exit cleanly.
