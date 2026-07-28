// PR-Gated Parallel Planner — orchestration loop with a human in the review seat
//
// Each iteration walks these phases:
//   Phase 0 (Reconcile):        Read every open pull request the loop owns
//                               (branches under `sandcastle/`) and act on the
//                               human's verdict:
//                                 approved         → merge the PR, close the issue
//                                 changes requested → revise the branch, push,
//                                                     re-request review
//                                 pending          → leave it alone
//   Phase 1 (Plan):             An opus agent analyzes open issues, builds a
//                               dependency graph, and outputs a <plan> JSON
//                               listing unblocked issues with branch names.
//                               Issues already in review are excluded.
//   Phase 2 (Execute + Review): For each issue, a sandbox is created via
//                               createSandbox(). The implementer runs first
//                               (100 iterations). If it produces commits, a
//                               reviewer runs in the same sandbox on the same
//                               branch (1 iteration). All issue pipelines run
//                               concurrently via Promise.allSettled().
//   Phase 3 (Open PR):          The branch is pushed to origin and a pr-author
//                               agent opens (or refreshes) the pull request.
//                               Nothing merges without a human verdict.
//   Phase 4 (Wait):             With no plannable work left but PRs still out
//                               for review, poll until a verdict lands.
//
// No agent ever merges its own work. Every git mutation against `origin`
// happens on the host, where `git` has SSH access and `gh` is authenticated.
//
// Usage:
//   npx tsx .sandcastle/main.mts
// Or add to package.json:
//   "scripts": { "sandcastle": "npx tsx .sandcastle/main.mts" }

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import * as sandcastle from "@ai-hero/sandcastle";
import { podman } from "@ai-hero/sandcastle/sandboxes/podman";
import { z } from "zod";

// The planner emits its plan as JSON inside <plan> tags; Output.object extracts
// and validates it against this schema. We use Zod here, but any Standard
// Schema validator works just as well — Valibot, ArkType, etc. See
// https://standardschema.dev.
const planSchema = z.object({
  issues: z.array(
    z.object({ id: z.string(), title: z.string(), branch: z.string() }),
  ),
});

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Maximum number of plan→execute→PR cycles before stopping.
// Raise this if your backlog is large; lower it for a quick smoke-test run.
const MAX_ITERATIONS = 10;

// Model used by every agent in the loop.
const MODEL = "claude-opus-4-8";

// Branch prefix the planner assigns (`sandcastle/issue-{id}`). It is also how
// the loop recognises which pull requests are its own, so it never touches a
// PR a human opened by hand.
const BRANCH_PREFIX = "sandcastle/";

// How approved PRs land. One of "--squash", "--merge", "--rebase".
const MERGE_METHOD = "--squash";

// GitHub refuses to let you approve your own pull request, so a solo repo where
// the loop and the reviewer share one token can never produce an APPROVED
// review decision. These labels are the escape hatch: the loop treats them
// exactly like a formal review verdict, so a human can drive it with one click.
// With a separate bot identity authoring PRs, the native review decision works
// and the labels are simply never needed.
const APPROVED_LABEL = "sandcastle:approved";
const CHANGES_REQUESTED_LABEL = "sandcastle:changes-requested";

// GitHub logins to request a review from when a PR is opened. Leave empty to
// open PRs without a requested reviewer.
const REVIEWERS: string[] = [];

// Phase 4 polling: how often to re-read PR state, and how long to keep waiting
// for a human before giving up and exiting.
//
// Set SANDCASTLE_REVIEW_WAIT_MINUTES=0 to exit as soon as there is nothing left
// to do instead of waiting. That is what a scheduled run wants: the schedule is
// the poll, and a run that sits waiting for a human holds the lock in
// .sandcastle/run.sh, blocking the next run from picking up new issues.
const POLL_INTERVAL_SECONDS = 60;
const REVIEW_WAIT_MINUTES = Number(
  process.env.SANDCASTLE_REVIEW_WAIT_MINUTES ?? 120,
);

if (!Number.isFinite(REVIEW_WAIT_MINUTES) || REVIEW_WAIT_MINUTES < 0) {
  throw new Error(
    `SANDCASTLE_REVIEW_WAIT_MINUTES must be a non-negative number, got "${process.env.SANDCASTLE_REVIEW_WAIT_MINUTES}"`,
  );
}

// Hooks run inside the sandbox once it is ready, before the agent starts.
//
// `npm ci` rather than `npm install`: it installs exactly what package-lock.json
// pins, and it fails loudly if the lock and package.json have drifted instead of
// quietly rewriting the lock inside a sandbox whose only job is one issue.
//
// Only sandboxes that own a git worktree may install anything. A run given no
// branch falls back to sandcastle's "head" branch strategy, which bind-mounts
// this working directory itself rather than a copy — so an install hook there
// runs against the live repo and overwrites the node_modules the host is
// currently executing main.mts from.
const worktreeHooks = {
  sandbox: {
    onSandboxReady: [{ command: "npm ci" }],
  },
};

// The host's node_modules is deliberately not copied into the worktree. It is
// built for the host's platform, while the sandbox is linux — and `npm ci`
// deletes node_modules and reinstalls from the lock regardless, so copying it in
// buys nothing.

// ---------------------------------------------------------------------------
// Host-side git and GitHub helpers
//
// The host is where `git` can reach `origin` over SSH and where `gh` is already
// authenticated, so every push, merge and issue close happens here. Agents in
// the sandbox read state and write code; the only GitHub writes they perform
// are `gh pr create`/`edit`/`comment`, which are pure API calls and work with
// the sandbox's GH_TOKEN.
// ---------------------------------------------------------------------------

const execFileAsync = promisify(execFile);

const capture = async (file: string, args: string[]): Promise<string> => {
  try {
    const { stdout } = await execFileAsync(file, args, {
      cwd: process.cwd(),
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const { stderr, message } = error as { stderr?: string; message: string };
    throw new Error(
      `${file} ${args.join(" ")} failed: ${stderr?.trim() || message}`,
    );
  }
};

const git = (...args: string[]) => capture("git", args);
const gh = (...args: string[]) => capture("gh", args);

async function ghJson<T>(...args: string[]): Promise<T> {
  return JSON.parse(await gh(...args)) as T;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GhAuthor {
  readonly login: string;
}

interface GhPullRequest {
  readonly number: number;
  readonly headRefName: string;
  readonly reviewDecision: string | null;
  readonly labels: { readonly name: string }[];
  readonly title: string;
  readonly url: string;
  readonly mergeable: string;
}

interface GhReview {
  readonly author: GhAuthor | null;
  readonly body: string;
  readonly state: string;
  readonly submittedAt: string;
}

interface GhComment {
  readonly author: GhAuthor | null;
  readonly body: string;
}

interface GhInlineComment {
  readonly user: GhAuthor | null;
  readonly path: string;
  readonly line: number | null;
  readonly body: string;
}

type ReviewVerdict = "approved" | "changes-requested" | "pending";

interface OwnedPr {
  readonly number: number;
  readonly branch: string;
  readonly issueId: string;
  readonly title: string;
  readonly url: string;
  readonly verdict: ReviewVerdict;
  readonly verdictLabel?: string;
  readonly mergeable: string;
}

// Create the two verdict labels up front so applying one is a single click in
// the GitHub UI. --force keeps this idempotent across runs.
const ensureVerdictLabels = async () => {
  const labels = [
    {
      name: APPROVED_LABEL,
      color: "0e8a16",
      description: "Sandcastle may merge this pull request",
    },
    {
      name: CHANGES_REQUESTED_LABEL,
      color: "d93f0b",
      description: "Sandcastle should revise this pull request and ask again",
    },
  ];

  for (const { name, color, description } of labels) {
    try {
      await gh(
        "label",
        "create",
        name,
        "--color",
        color,
        "--description",
        description,
        "--force",
      );
    } catch (error) {
      console.warn(`  ! could not create label ${name}: ${error}`);
    }
  }
};

// A label always wins over the native review decision: it is the explicit
// instruction a human just gave, and on a self-authored PR it is the only
// signal available.
const verdictOf = (pr: GhPullRequest): [ReviewVerdict, string | undefined] => {
  const labels = pr.labels.map((label) => label.name);

  if (labels.includes(APPROVED_LABEL)) return ["approved", APPROVED_LABEL];
  if (labels.includes(CHANGES_REQUESTED_LABEL)) {
    return ["changes-requested", CHANGES_REQUESTED_LABEL];
  }

  switch (pr.reviewDecision) {
    case "APPROVED":
      return ["approved", undefined];
    case "CHANGES_REQUESTED":
      return ["changes-requested", undefined];
    default:
      return ["pending", undefined];
  }
};

// Whether a "changes requested" review still stands. A review that predates the
// newest commit on the branch has already been answered — the reviewer simply
// has not looked again yet. Without this the loop would revise the same PR on
// every pass whenever it cannot reset the native review decision (see
// requestReviewAgain), and Phase 4 would treat that PR as actionable forever.
const hasOutstandingFeedback = async (prNumber: number): Promise<boolean> => {
  const { reviews, commits } = await ghJson<{
    reviews: GhReview[];
    commits: { committedDate: string }[];
  }>("pr", "view", String(prNumber), "--json", "reviews,commits");

  const latestReview = reviews
    .filter((review) => review.state === "CHANGES_REQUESTED")
    .map((review) => review.submittedAt)
    .sort()
    .at(-1);

  const latestCommit = commits
    .map((commit) => commit.committedDate)
    .sort()
    .at(-1);

  if (!latestReview || !latestCommit) return true;
  return latestReview > latestCommit;
};

// Open PRs the loop owns, identified by branch name rather than by author so a
// re-run under a different token still recognises its own work.
//
// The verdict each PR carries is the one every phase acts on, which is why the
// already-answered check happens here rather than at the point of use: if the
// reconcile phase and the wait phase disagreed about what counts as actionable,
// the loop would spin.
const listOwnedPrs = async (): Promise<OwnedPr[]> => {
  const prs = await ghJson<GhPullRequest[]>(
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,headRefName,reviewDecision,labels,title,url,mergeable",
  );

  const owned = prs.flatMap((pr) => {
    if (!pr.headRefName.startsWith(BRANCH_PREFIX)) return [];

    const issueId = /issue-(\d+)$/.exec(pr.headRefName)?.[1];
    if (!issueId) {
      console.warn(
        `  ! ignoring PR #${pr.number}: branch ${pr.headRefName} carries no issue id`,
      );
      return [];
    }

    const [verdict, verdictLabel] = verdictOf(pr);

    return [
      {
        number: pr.number,
        branch: pr.headRefName,
        issueId,
        title: pr.title,
        url: pr.url,
        verdict,
        verdictLabel,
        mergeable: pr.mergeable,
      },
    ];
  });

  return Promise.all(
    owned.map(async (pr) => {
      // A verdict label is an instruction the human just gave, so it stands
      // whatever the branch has done since. A native review decision is a
      // sticky flag, so it needs checking against the branch.
      if (pr.verdict !== "changes-requested" || pr.verdictLabel) return pr;
      if (await hasOutstandingFeedback(pr.number)) return pr;

      return { ...pr, verdict: "pending" as const };
    }),
  );
};

const findPrNumberForBranch = async (
  branch: string,
): Promise<number | undefined> => {
  const prs = await ghJson<{ number: number }[]>(
    "pr",
    "list",
    "--state",
    "open",
    "--head",
    branch,
    "--json",
    "number",
  );

  return prs[0]?.number;
};

// Publish whatever the sandbox committed. podman is a bind-mount provider, so
// commits are already on the branch in the host repo and this is safe to call
// while the sandbox is still open. Switching to an isolated provider (which
// merges back only on close) would mean moving these calls after close().
//
// Deliberately a plain fast-forward push, never a forced one. Two very
// different things can reject it, and the error below must not assume either:
// the pre-push Gate refusing the commits being pushed (the hook declines the
// push before it leaves the host — see docs/adr/0001), or origin holding
// commits this branch does not, e.g. a human pushed a fixup to the PR. Quietly
// forcing past the second is far worse than stopping.
const pushBranch = async (branch: string) => {
  try {
    await git("push", "origin", `${branch}:${branch}`);
  } catch (error) {
    throw new Error(
      `pushing ${branch} was rejected. Either the pre-push Gate refused the commits being pushed, or origin/${branch} has commits this branch does not — read the output below to tell which, then fix the Gate failure or merge origin in by hand before re-running.\n${error}`,
    );
  }
};

// Everything the reviewer wrote: the review summaries, their inline comments,
// and plain PR comments. Feedback from earlier rounds is included too — the
// revising agent is told to check the diff and skip anything already done,
// which is more reliable than guessing at timestamps here.
const collectReviewFeedback = async (
  pr: OwnedPr,
): Promise<{ feedback: string; reviewers: string[] }> => {
  const { reviews, comments } = await ghJson<{
    reviews: GhReview[];
    comments: GhComment[];
  }>("pr", "view", String(pr.number), "--json", "reviews,comments");

  const inline = await ghJson<GhInlineComment[]>(
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${pr.number}/comments`,
  );

  const sections: string[] = [];

  for (const review of reviews) {
    if (!review.body.trim()) continue;
    sections.push(
      `### Review by @${review.author?.login ?? "unknown"} (${review.state})\n\n${review.body.trim()}`,
    );
  }

  for (const comment of inline) {
    if (!comment.body.trim()) continue;
    const location = comment.line
      ? `${comment.path}:${comment.line}`
      : comment.path;
    sections.push(
      `### Inline comment by @${comment.user?.login ?? "unknown"} on ${location}\n\n${comment.body.trim()}`,
    );
  }

  for (const comment of comments) {
    if (!comment.body.trim()) continue;
    sections.push(
      `### PR comment by @${comment.author?.login ?? "unknown"}\n\n${comment.body.trim()}`,
    );
  }

  const reviewers = [
    ...new Set(
      reviews
        .filter((review) => review.state === "CHANGES_REQUESTED")
        .map((review) => review.author?.login)
        .filter((login): login is string => Boolean(login)),
    ),
  ];

  const feedback =
    sections.length > 0
      ? sections.join("\n\n")
      : "The reviewer left no written feedback. Re-read the diff critically and fix what a reviewer would most plausibly object to.";

  return { feedback, reviewers };
};

// Putting the PR back in front of the reviewer. Requesting a review resets the
// native review decision to REVIEW_REQUIRED, so an addressed PR stops looking
// actionable on the next pass.
const requestReviewAgain = async (pr: OwnedPr, reviewers: string[]) => {
  for (const login of reviewers) {
    try {
      await gh(
        "api",
        "-X",
        "POST",
        `repos/{owner}/{repo}/pulls/${pr.number}/requested_reviewers`,
        "-f",
        `reviewers[]=${login}`,
      );
      console.log(`  re-requested review from @${login}`);
    } catch (error) {
      // Expected when the reviewer is also the PR author — GitHub rejects it.
      console.warn(`  ! could not re-request review from @${login}: ${error}`);
    }
  }
};

// The verdict label is the human's instruction, and it has now been carried
// out. Clearing it is what stops the loop acting on the same verdict forever.
const clearVerdictLabel = async (pr: OwnedPr) => {
  if (!pr.verdictLabel) return;

  try {
    await gh(
      "pr",
      "edit",
      String(pr.number),
      "--remove-label",
      pr.verdictLabel,
    );
  } catch (error) {
    console.warn(
      `  ! could not remove label ${pr.verdictLabel} from PR #${pr.number}: ${error}`,
    );
  }
};

const isMerged = async (prNumber: number): Promise<boolean> => {
  const { state } = await ghJson<{ state: string }>(
    "pr",
    "view",
    String(prNumber),
    "--json",
    "state",
  );

  return state === "MERGED";
};

const mergePr = async (pr: OwnedPr): Promise<boolean> => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await gh(
        "pr",
        "merge",
        String(pr.number),
        MERGE_METHOD,
        "--delete-branch",
      );
      return true;
    } catch (error) {
      // --delete-branch can fail on the local branch after the merge itself
      // succeeded (the branch is still checked out in a reused worktree), so
      // the PR state is the source of truth, not the exit code.
      if (await isMerged(pr.number)) return true;

      if (attempt === 3) {
        console.error(`  ✗ could not merge PR #${pr.number}: ${error}`);
        return false;
      }

      console.log(`  merge attempt ${attempt} failed, retrying in 10s…`);
      await sleep(10_000);
    }
  }

  return false;
};

// `Closes #N` in the PR body only auto-closes the issue when the PR merges into
// the repo's default branch. The loop may well be running against a long-lived
// feature branch, so close explicitly if GitHub did not.
const closeIssueIfOpen = async (issueId: string, prUrl: string) => {
  try {
    const { state } = await ghJson<{ state: string }>(
      "issue",
      "view",
      issueId,
      "--json",
      "state",
    );
    if (state !== "OPEN") return;

    await gh("issue", "close", issueId, "--comment", `Merged via ${prUrl}`);
    console.log(`  closed issue #${issueId}`);
  } catch (error) {
    console.warn(`  ! could not close issue #${issueId}: ${error}`);
  }
};

// ---------------------------------------------------------------------------
// Phase 0 handlers
// ---------------------------------------------------------------------------

// An approved PR that conflicts with its base cannot merge. Resolve the
// conflicts on the PR branch — never on the base — so the human's approval
// still refers to a branch they can inspect.
const resolveConflicts = async (pr: OwnedPr) => {
  const sandbox = await sandcastle.createSandbox({
    branch: pr.branch,
    sandbox: podman(),
    hooks: worktreeHooks,
  });

  try {
    await sandbox.run({
      name: "conflict-resolver",
      maxIterations: 20,
      agent: sandcastle.claudeCode(MODEL),
      promptFile: "./.sandcastle/resolve-conflicts-prompt.md",
      promptArgs: {
        PR_NUMBER: String(pr.number),
        BRANCH: pr.branch,
      },
    });
  } finally {
    await sandbox.close();
  }

  await pushBranch(pr.branch);
};

const mergeApprovedPr = async (pr: OwnedPr) => {
  console.log(`\n  → merging PR #${pr.number} (${pr.branch}): ${pr.title}`);

  if (pr.mergeable === "CONFLICTING") {
    console.log(`  PR #${pr.number} conflicts with its base — resolving first`);
    await resolveConflicts(pr);
  }

  if (!(await mergePr(pr))) return false;

  console.log(`  ✓ merged PR #${pr.number}`);
  await closeIssueIfOpen(pr.issueId, pr.url);
  await clearVerdictLabel(pr);
  return true;
};

const addressReviewFeedback = async (pr: OwnedPr) => {
  console.log(
    `\n  → addressing review feedback on PR #${pr.number} (${pr.branch})`,
  );

  const { feedback, reviewers } = await collectReviewFeedback(pr);

  const sandbox = await sandcastle.createSandbox({
    branch: pr.branch,
    sandbox: podman(),
    hooks: worktreeHooks,
  });

  try {
    await sandbox.run({
      name: "reviser",
      maxIterations: 50,
      agent: sandcastle.claudeCode(MODEL),
      promptFile: "./.sandcastle/address-review-prompt.md",
      promptArgs: {
        PR_NUMBER: String(pr.number),
        TASK_ID: pr.issueId,
        BRANCH: pr.branch,
        FEEDBACK: feedback,
      },
    });
  } finally {
    await sandbox.close();
  }

  // Push before clearing the verdict, so the PR the human looks at next
  // already contains the revisions.
  await pushBranch(pr.branch);
  await clearVerdictLabel(pr);
  await requestReviewAgain(pr, reviewers);

  console.log(`  ✓ PR #${pr.number} revised and back out for review`);
};

// ---------------------------------------------------------------------------
// Phase 2 + 3: one issue, from empty branch to open pull request
// ---------------------------------------------------------------------------

interface PlannedIssue {
  readonly id: string;
  readonly title: string;
  readonly branch: string;
}

const workIssue = async (issue: PlannedIssue): Promise<boolean> => {
  const sandbox = await sandcastle.createSandbox({
    branch: issue.branch,
    sandbox: podman(),
    hooks: worktreeHooks,
  });

  try {
    const implement = await sandbox.run({
      name: "implementer",
      maxIterations: 100,
      agent: sandcastle.claudeCode(MODEL),
      promptFile: "./.sandcastle/implement-prompt.md",
      promptArgs: {
        TASK_ID: issue.id,
        ISSUE_TITLE: issue.title,
        BRANCH: issue.branch,
      },
    });

    if (implement.commits.length === 0) {
      console.log(`  ${issue.id}: no commits — nothing to review or open`);
      return false;
    }

    await sandbox.run({
      name: "reviewer",
      maxIterations: 1,
      agent: sandcastle.claudeCode(MODEL),
      promptFile: "./.sandcastle/review-prompt.md",
      promptArgs: {
        BRANCH: issue.branch,
      },
    });

    // `gh pr create` needs the head branch on origin, so the host publishes it
    // before the pr-author agent runs.
    await pushBranch(issue.branch);
    const existingPr = await findPrNumberForBranch(issue.branch);

    await sandbox.run({
      name: "pr-author",
      maxIterations: 5,
      agent: sandcastle.claudeCode(MODEL),
      promptFile: "./.sandcastle/pr-prompt.md",
      promptArgs: {
        TASK_ID: issue.id,
        ISSUE_TITLE: issue.title,
        BRANCH: issue.branch,
        EXISTING_PR: existingPr ? String(existingPr) : "none",
        REVIEWERS: REVIEWERS.length > 0 ? REVIEWERS.join(", ") : "none",
      },
    });

    return true;
  } finally {
    await sandbox.close();
  }
};

// ---------------------------------------------------------------------------
// Phase 4: wait for a human
// ---------------------------------------------------------------------------

// Returns true when there is something to act on, false when the wait timed
// out. Nothing is planned or executed while waiting: the loop is deliberately
// idle until a human moves a PR forward.
const waitForReviewActivity = async (): Promise<boolean> => {
  const deadline = Date.now() + REVIEW_WAIT_MINUTES * 60_000;

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_SECONDS * 1000);

    const prs = await listOwnedPrs();
    if (prs.length === 0) return true;
    if (prs.some((pr) => pr.verdict !== "pending")) return true;

    const minutesLeft = Math.round((deadline - Date.now()) / 60_000);
    console.log(
      `  … ${prs.length} PR(s) still awaiting review (${minutesLeft} min before giving up)`,
    );
  }

  return false;
};

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

// Every pull request targets whatever the host repo has checked out, so being
// on a branch the loop itself created means the work would stack up on top of
// unreviewed code instead of going out for review against the real base.
const baseBranch = await git("rev-parse", "--abbrev-ref", "HEAD");

if (baseBranch.startsWith(BRANCH_PREFIX)) {
  throw new Error(
    `The host repo is on ${baseBranch}, which is a branch this loop manages. Check out the branch you want pull requests to target before running.`,
  );
}

await ensureVerdictLabels();

console.log(`Pull requests will target ${baseBranch}.`);

for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
  console.log(`\n=== Iteration ${iteration}/${MAX_ITERATIONS} ===\n`);

  // -------------------------------------------------------------------------
  // Phase 0: Reconcile open pull requests
  //
  // The human's verdict on each open PR decides what happens to it. Approved
  // PRs merge first, so any issue they unblock is visible to the planner in
  // the same iteration.
  //
  // Merges run sequentially — they all land on the same base branch — while
  // revisions run concurrently, each in its own sandbox on its own branch.
  // -------------------------------------------------------------------------
  const openPrs = await listOwnedPrs();

  const approved = openPrs.filter((pr) => pr.verdict === "approved");
  const changesRequested = openPrs.filter(
    (pr) => pr.verdict === "changes-requested",
  );
  const awaitingReview = openPrs.filter((pr) => pr.verdict === "pending");

  console.log(
    `Open pull requests: ${approved.length} approved, ${changesRequested.length} with changes requested, ${awaitingReview.length} awaiting review.`,
  );

  for (const pr of approved) {
    try {
      await mergeApprovedPr(pr);
    } catch (error) {
      console.error(`  ✗ merging PR #${pr.number} failed: ${error}`);
    }
  }

  const revisions = await Promise.allSettled(
    changesRequested.map((pr) => addressReviewFeedback(pr)),
  );

  for (const [i, outcome] of revisions.entries()) {
    if (outcome.status === "rejected") {
      console.error(
        `  ✗ revising PR #${changesRequested[i]!.number} failed: ${outcome.reason}`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Phase 1: Plan
  //
  // The planning agent (opus, for deeper reasoning) reads the open issue list,
  // builds a dependency graph, and selects the issues that can be worked in
  // parallel right now (i.e., no blocking dependencies on other open issues).
  //
  // Issues that already have an open PR are excluded — they are in the
  // human's hands, and re-planning them would fight Phase 0 for the branch.
  //
  // It outputs a <plan> JSON block — Output.object parses and validates it.
  // -------------------------------------------------------------------------
  const inReview = await listOwnedPrs();

  const plan = await sandcastle.run({
    // No install hook: this run has no branch, so sandcastle's default "head"
    // strategy bind-mounts the live working directory instead of a worktree.
    // The planner only reads issues through `gh`, so it needs no dependencies.
    sandbox: podman(),
    name: "planner",
    // One iteration is enough: the planner just needs to read and reason,
    // not write code. (Structured output requires maxIterations: 1.)
    maxIterations: 1,
    // Opus for planning: dependency analysis benefits from deeper reasoning.
    agent: sandcastle.claudeCode(MODEL),
    promptFile: "./.sandcastle/plan-prompt.md",
    promptArgs: {
      ISSUES_IN_REVIEW:
        inReview.length > 0
          ? inReview
              .map((pr) => `- #${pr.issueId} (PR #${pr.number}: ${pr.url})`)
              .join("\n")
          : "(none)",
    },
    // Extract and validate the <plan> JSON into a typed object. Throws
    // StructuredOutputError if the tag is missing, the JSON is malformed, or
    // validation fails — which aborts the loop.
    output: sandcastle.Output.object({ tag: "plan", schema: planSchema }),
  });

  // Annotated rather than inferred: `RunOptions.output` widens the structured
  // output type to `any`, so this is where the plan's shape is pinned down.
  const plannedIssues: PlannedIssue[] = plan.output.issues;

  // Belt and braces: the planner is asked to skip these, and the loop drops
  // them if it does not.
  const issuesInReview = new Set(inReview.map((pr) => pr.issueId));
  const issues = plannedIssues.filter(
    (issue) => !issuesInReview.has(issue.id),
  );

  if (issues.length === 0) {
    // -----------------------------------------------------------------------
    // Phase 4: Wait
    //
    // Nothing plannable. Either everything is done, or every remaining issue
    // is blocked behind a PR a human has not looked at yet.
    // -----------------------------------------------------------------------
    if (inReview.length === 0) {
      console.log("No unblocked issues and no open pull requests. Exiting.");
      break;
    }

    if (REVIEW_WAIT_MINUTES === 0) {
      console.log(
        `\nNothing left to do. ${inReview.length} pull request(s) are with their reviewer — exiting for the next scheduled run to pick up.`,
      );
      break;
    }

    console.log(
      `\nNo unblocked issues. Waiting on ${inReview.length} pull request(s) under review.`,
    );

    if (!(await waitForReviewActivity())) {
      console.log(
        `No review activity in ${REVIEW_WAIT_MINUTES} minutes. Exiting — re-run to pick up where this left off.`,
      );
      break;
    }

    continue;
  }

  console.log(
    `Planning complete. ${issues.length} issue(s) to work in parallel:`,
  );
  for (const issue of issues) {
    console.log(`  ${issue.id}: ${issue.title} → ${issue.branch}`);
  }

  // -------------------------------------------------------------------------
  // Phase 2 + 3: Execute, review, and open a pull request
  //
  // For each issue, create a sandbox via createSandbox() so the implementer,
  // reviewer and pr-author share the same sandbox instance per branch. The
  // implementer runs first; if it produces commits, the reviewer runs, the
  // host pushes the branch, and the pr-author opens the PR.
  //
  // Promise.allSettled means one failing pipeline doesn't cancel the others.
  // -------------------------------------------------------------------------
  const settled = await Promise.allSettled(issues.map(workIssue));

  // Log any agents that threw (network error, sandbox crash, etc.).
  for (const [i, outcome] of settled.entries()) {
    if (outcome.status === "rejected") {
      console.error(
        `  ✗ ${issues[i]!.id} (${issues[i]!.branch}) failed: ${outcome.reason}`,
      );
    }
  }

  const opened = settled.filter(
    (outcome) => outcome.status === "fulfilled" && outcome.value,
  ).length;

  console.log(
    `\nExecution complete. ${opened} pull request(s) opened or refreshed and waiting on review.`,
  );
}

console.log("\nAll done.");
