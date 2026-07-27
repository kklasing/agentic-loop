import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The seam is git's pre-push contract: whitespace-separated ref lines on stdin,
// an exit status out. These tests drive the standalone script exactly as git
// would, substituting a trivial Gate via the environment so a "run" is a
// millisecond `grep` rather than a real type check. Nothing here reaches into
// how the temporary worktree is made or torn down — only what the caller sees.

const SCRIPT = fileURLToPath(new URL("./pre-push-gate.mjs", import.meta.url));
const ZERO = "0".repeat(40);

const fixtures: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const initRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "prepush-fixture-"));
  fixtures.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "gate@test.invalid");
  git(dir, "config", "user.name", "Gate Test");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
};

// Each commit records a PASS/FAIL marker the stub Gate can read, so a Gate
// verdict is a property of a specific commit rather than of the working tree.
const commit = (dir: string, marker: "PASS" | "FAIL"): string => {
  writeFileSync(join(dir, "marker.txt"), `${marker}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `set marker ${marker}`);
  return git(dir, "rev-parse", "HEAD");
};

// A stub Gate that passes only if the checked-out commit carries a PASS marker,
// evaluated in the worktree the script hands it.
const MARKER_GATE = "grep -q PASS marker.txt";

const runGate = (repo: string, stdin: string, gateCmd: string) =>
  spawnSync("node", [SCRIPT], {
    cwd: repo,
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, PRE_PUSH_GATE_CMD: gateCmd },
  });

const refLine = (localSha: string, remoteSha = ZERO): string =>
  `refs/heads/main ${localSha} refs/heads/main ${remoteSha}\n`;

const worktreeCount = (repo: string): number =>
  git(repo, "worktree", "list", "--porcelain")
    .split("\n\n")
    .filter((block) => block.trim().length > 0).length;

afterEach(() => {
  for (const dir of fixtures.splice(0)) {
    execFileSync("rm", ["-rf", dir]);
  }
});

describe("pre-push gate", () => {
  it("allows a push whose Gate passes", () => {
    const repo = initRepo();
    const sha = commit(repo, "PASS");

    const result = runGate(repo, refLine(sha), MARKER_GATE);

    expect(result.status).toBe(0);
  });

  it("refuses a push whose Gate fails", () => {
    const repo = initRepo();
    const sha = commit(repo, "FAIL");

    const result = runGate(repo, refLine(sha), MARKER_GATE);

    expect(result.status).not.toBe(0);
  });

  it("skips a branch deletion (all-zero local sha) rather than checking it", () => {
    const repo = initRepo();
    commit(repo, "PASS");

    // A Gate that always fails: if the deletion were checked, the push would be
    // refused. It is allowed because there is no commit to check.
    const result = runGate(repo, refLine(ZERO), "false");

    expect(result.status).toBe(0);
  });

  it("refuses the push when one of several pushed refs fails its Gate", () => {
    const repo = initRepo();
    const passing = commit(repo, "PASS");
    const failing = commit(repo, "FAIL");

    const stdin = refLine(passing) + refLine(failing);
    const result = runGate(repo, stdin, MARKER_GATE);

    expect(result.status).not.toBe(0);
  });

  it("leaves no temporary worktree behind on the passing path", () => {
    const repo = initRepo();
    const sha = commit(repo, "PASS");

    runGate(repo, refLine(sha), MARKER_GATE);

    expect(worktreeCount(repo)).toBe(1);
  });

  it("leaves no temporary worktree behind on the failing path", () => {
    const repo = initRepo();
    const sha = commit(repo, "FAIL");

    runGate(repo, refLine(sha), MARKER_GATE);

    expect(worktreeCount(repo)).toBe(1);
  });

  it("checks the pushed commit, not whatever is in the working tree", () => {
    const repo = initRepo();
    const passing = commit(repo, "PASS");
    // Move the working tree to a failing commit; the pushed sha is still PASS.
    commit(repo, "FAIL");

    const result = runGate(repo, refLine(passing), MARKER_GATE);

    expect(result.status).toBe(0);
  });
});
