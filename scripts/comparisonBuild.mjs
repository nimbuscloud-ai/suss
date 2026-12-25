/**
 * comparisonBuild.mjs: a second build of suss at another commit, for the
 * scripts that run two builds side by side (benchmark.mjs, byteCheck.mjs).
 *
 * The build lives in a worktree of its own under the temp directory and
 * is kept for the next comparison. `npm run build` builds every package
 * in dependency order: a pack, then @suss/packs that bundles it, then the
 * CLI. `git worktree list` shows the builds and `git worktree remove`
 * takes one back out.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { ROOT } from "./workspacePackages.mjs";

export function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

export function git(args, cwd = ROOT) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    fail(`git ${args.join(" ")} failed: ${(res.stderr ?? "").trim()}`);
  }
  return (res.stdout ?? "").trim();
}

/**
 * A commit's first nine characters, which is also the name of its build's
 * folder. Git's own length grows with the repository, and then no script
 * would find the builds that are there.
 */
function shortSha(ref, cwd = ROOT) {
  return git(["rev-parse", "--short=9", ref], cwd);
}

/** The CLI entry point of the checkout at `dir`. */
export function binFor(dir) {
  return path.join(dir, "packages", "cli", "dist", "bin.js");
}

export function describeBuild(dir, label) {
  const sha = shortSha("HEAD", dir);
  const dirty = git(["status", "--porcelain"], dir) !== "";
  return { label, dir, sha, dirty };
}

/** The build in this checkout, which has to have been built already. */
export function thisBuild() {
  if (!fs.existsSync(binFor(ROOT))) {
    fail("This checkout has no built CLI. Run `npm run build` first.");
  }
  return describeBuild(ROOT, "this build");
}

/** Builds `ref` in a worktree of its own, or reuses an earlier build. */
export function buildAt(ref) {
  const sha = shortSha(ref);
  const dir = path.join(os.tmpdir(), "suss-benchmark-builds", sha);
  if (!fs.existsSync(binFor(dir))) {
    if (!fs.existsSync(dir)) {
      process.stderr.write(
        `Preparing a build at ${sha}. This takes a few minutes.\n`,
      );
      git(["worktree", "add", "--detach", dir, sha]);
    }
    runOrFail(dir, "npm", ["install", "--no-audit", "--no-fund"]);
    // The task cache is keyed by what a task reads, not by the tree that
    // ran it, so a shared cache could restore this build's artifacts into
    // the author's tree. This build caches inside its own worktree.
    runOrFail(dir, "npm", ["run", "build"], {
      TURBO_CACHE_DIR: path.join(dir, ".turbo", "benchmark-cache"),
    });
  }
  return describeBuild(dir, sha);
}

/** A build given as a bin.js: a suss checkout's, or an installed CLI's. */
export function buildFromBin(bin, label) {
  const checkout = path.resolve(path.dirname(bin), "..", "..", "..");
  const isCheckout =
    fs.existsSync(path.join(checkout, "packages", "cli", "package.json")) &&
    fs.existsSync(path.join(checkout, ".git"));
  if (isCheckout) {
    return { ...describeBuild(checkout, label), bin };
  }
  return { label, dir: null, sha: "installed", dirty: false, bin };
}

/**
 * The build a command line asks for: a CLI's bin.js, or a git ref, which is
 * built when it hasn't been. `fetch` updates origin before reading a ref.
 */
export function resolveBuild(spec, label, { fetch = false } = {}) {
  if (spec.endsWith(".js")) {
    if (!fs.existsSync(spec)) {
      fail(`No CLI at ${spec}. Run \`npm run build\` first.`);
    }
    return buildFromBin(path.resolve(spec), label);
  }
  if (fetch) {
    git(["fetch", "--quiet", "origin"]);
  }
  const built = buildAt(spec);
  return { ...built, label, bin: binFor(built.dir) };
}

function runOrFail(cwd, command, args, env = {}) {
  const res = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (res.status !== 0) {
    fail(`${command} ${args.join(" ")} failed in ${cwd}.`);
  }
}

/**
 * For the scripts that time a build. The logs of earlier runs have this
 * limit, so peaks and times compare, and the perf workflow's runner has
 * 16 GB for everything, which leaves too little beside a larger heap.
 */
const TIMED_HEAP_MB = 8192;

/** For the scripts that compare summaries. The largest field app runs out of 8192. */
const LARGEST_APP_HEAP_MB = 12_288;

/** The heap limit in megabytes that `--heap` gives, or the one every field app fits in. */
export function heapLimit(text = String(LARGEST_APP_HEAP_MB)) {
  const megabytes = Number(text);
  if (!Number.isInteger(megabytes) || megabytes <= 0) {
    fail(
      `--heap takes a number of megabytes, such as --heap 16384. It got ${text}.`,
    );
  }
  return megabytes;
}

/**
 * Gives every build the same heap and young generation, so the CLI never
 * starts itself again and the measured process is the one doing the work.
 * As flags they win over NODE_OPTIONS, which differs from shell to shell.
 */
export async function heapFlags(megabytes = TIMED_HEAP_MB) {
  const heap = await import(
    pathToFileURL(path.join(ROOT, "packages", "cli", "dist", "heapSize.js"))
      .href
  );
  return [
    `--max-old-space-size=${megabytes}`,
    heap.youngGenerationFlag(megabytes),
  ];
}
