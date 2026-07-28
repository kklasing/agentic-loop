#!/usr/bin/env node
// The Gate at push time.
//
// The Harness pushes on the host, from the repo root, on a branch that is not
// checked out there — the commits were made by an agent in a Sandbox whose
// worktree is elsewhere. A hook that checked the working tree would check the
// wrong code: it could pass while publishing a broken branch, or fail on the
// maintainer's unrelated uncommitted edits. So this script reads the refs git
// hands it and checks the commits actually being pushed. See docs/adr/0001.
//
// Contract — git's pre-push contract:
//   stdin:  <local-ref> <local-sha> <remote-ref> <remote-sha>  (one line per ref)
//   env:    PRE_PUSH_GATE_CMD — the Gate command, defaulting to the real Gate
//   exit:   0 = allow the push, non-zero = refuse it
//
// For each ref it checks the pushed commit out into a detached temporary
// worktree, makes the installed dependencies reachable from it, runs the Gate
// there, and removes the worktree on both the passing and the failing path.
// A branch deletion (an all-zero local sha) has no commit to check and is
// skipped.
import { execFileSync, execSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GATE =
  process.env.PRE_PUSH_GATE_CMD ??
  "npm run typecheck && npm run lint && npm run test";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

const isDeletion = (sha) => /^0+$/.test(sha);

// One pushed commit, checked in isolation from the working tree.
const gateCommit = (sha) => {
  const repoRoot = git("rev-parse", "--show-toplevel");
  const parent = mkdtempSync(join(tmpdir(), "prepush-gate-"));
  const worktree = join(parent, "worktree");

  try {
    git("worktree", "add", "--detach", "--quiet", worktree, sha);

    // The temporary checkout has no dependencies of its own; make the ones
    // already installed at the repo root reachable so the Gate can run.
    const nodeModules = join(repoRoot, "node_modules");
    if (existsSync(nodeModules)) {
      symlinkSync(nodeModules, join(worktree, "node_modules"), "dir");
    }

    try {
      execSync(GATE, { cwd: worktree, stdio: "inherit" });
      return true;
    } catch {
      return false;
    }
  } finally {
    // Best-effort teardown on every path — a passing Gate must not leak a
    // worktree any more than a failing one.
    try {
      git("worktree", "remove", "--force", worktree);
    } catch {
      // Fall through to removing the directory regardless.
    }
    rmSync(parent, { recursive: true, force: true });
    try {
      git("worktree", "prune");
    } catch {
      // Nothing left to prune is fine.
    }
  }
};

const main = () => {
  const stdin = readFileSync(0, "utf8");
  const refs = stdin
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(/\s+/));

  let refused = false;
  for (const [, localSha] of refs) {
    if (isDeletion(localSha)) continue;
    if (!gateCommit(localSha)) refused = true;
  }

  process.exit(refused ? 1 : 0);
};

main();
