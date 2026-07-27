# agentic-loop

Two halves in one repo: a **Harness** that works GitHub issues in parallel
sandboxes, and the **Product** it builds. A human holds the only merge decision.

## Language

**Harness**:
The orchestration that plans, executes, reviews and publishes work — `.sandcastle/`.
_Avoid_: loop, sandcastle (that is the library it is built on)

**Product**:
The Next.js application the Harness builds, and this repo's deliverable.
_Avoid_: app, frontend

**Run**:
One execution of the Harness through its five phases, start to exit.
_Avoid_: iteration, cycle, loop

**Supervisor**:
The long-lived process that starts a Run on an interval and never starts two at once.
_Avoid_: scheduler, daemon, loop

**Sandbox**:
A container holding one Issue's worktree, shared by that Issue's implementer, reviewer and pr-author.
_Avoid_: container, environment

**Gate**:
The checks that decide whether code is fit to publish — type check, lint, test.
_Avoid_: CI (CI is one of three places the Gate runs), checks, validation

**Verdict**:
The human's decision on a Pull Request — approved or changes-requested.
_Avoid_: review, approval (a Verdict may also be a rejection)

## Relationships

- A **Run** plans over open **Issues** labelled `ready-for-agent`; anything already in review is excluded
- Each planned **Issue** gets exactly one **Sandbox** and one `sandcastle/issue-N` branch
- A **Sandbox** only ever produces commits; the host publishes them and opens the **Pull Request**
- A **Pull Request** merges only on a human **Verdict** — never on a **Gate** result
- The **Gate** runs at three points: commit time inside the **Sandbox**, push time on the host, and on the **Pull Request** as CI
- A **Supervisor** starts many **Runs**; a **Run** never starts a **Supervisor**

## Example dialogue

> **Dev:** "If the **Gate** goes red on a **Pull Request**, does the **Harness** back the change out?"
>
> **Domain expert:** "No. A red **Gate** is information for the human, not an
> instruction to the **Harness**. It sits there until someone gives it a
> **Verdict** — approved, or changes-requested so the next **Run** revises it."
>
> **Dev:** "And if the **Gate** goes red at push time instead?"
>
> **Domain expert:** "Then there is no **Pull Request** yet, so nothing to give a
> **Verdict** on. The push is refused, that **Issue**'s pipeline fails alone, and
> the next **Run** picks the **Issue** up again because it never entered review."

## Flagged ambiguities

- "loop" was used for three things — the **Harness**, the **Supervisor**'s schedule, and a single **Run**. Resolved: they are distinct; `npm run loop` starts a **Supervisor**.
- Commit convention was split: three Harness prompts (implementer, reviser, conflict-resolver) demanded a `RALPH:` prefix, which is not a conventional commit, while every hand-written commit is one. Resolved: conventional commits for humans and agents alike, enforced by commitlint, with agent-authored commits carrying a `RALPH,` marker inside the subject — `feat: RALPH, add the landing page`. The marker is deliberate and load-bearing: agent work must stay identifiable at a glance. It carries into the Pull Request title too, since squash-merging makes that title the only commit on the base branch.
- Package manager was split: a committed `pnpm-lock.yaml` against `npm run` everywhere in the scripts, prompts and README. Resolved: npm.
- "checks" was used for both the local hooks and CI. Resolved: both are the **Gate**; the difference is only where it runs.
