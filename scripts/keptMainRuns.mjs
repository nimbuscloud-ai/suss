/**
 * keptMainRuns.mjs: keep main's byte check extracts of the field apps
 * between runs.
 *
 * Main moves a few times a day, and a byte check spent half its time
 * extracting every field app with main's build again. A run of main's
 * build on a field app is kept under the build's dist fingerprint, keyed
 * by everything the extract reads: the input's command and arguments, the
 * clone's commit and every file its git status lists, Node's version and
 * flags, the SUSS_ environment and what these scripts say. A later run
 * with the same key copies the kept summaries instead of extracting
 * again. Fixture and self inputs come from the checkout under test and are
 * fast, so those run every time.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const KEPT_ROOT = path.join(
  os.homedir(),
  ".cache",
  "suss-byte-check",
  "kept-main",
);

/** How many main builds keep their runs, since branches open at once start from different ones. */
const KEPT_BUILDS = 8;

/** The groups whose inputs read a pinned clone outside this checkout. */
export const KEPT_GROUPS = new Set(["field", "extra"]);

/** The paths one `git status` call lists, NUL separated, with the rename sources dropped. */
function statusPaths(dir, args) {
  const res = spawnSync(
    "git",
    ["-C", dir, "status", "--porcelain=v1", "-z", ...args],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (res.status !== 0) {
    return null;
  }
  const paths = [];
  const fields = res.stdout.split("\0").filter((field) => field !== "");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    paths.push(field.slice(3));
    if (field[0] === "R" || field[0] === "C") {
      i++;
    }
  }
  return paths;
}

/**
 * Every changed, untracked or ignored path in a clone, with its size and
 * when it last changed. Untracked files are listed one by one; an ignored
 * directory such as `node_modules` is listed once, and installing into it
 * changes its time. Null when git cannot read the directory.
 */
export function cloneState(dir) {
  const changed = statusPaths(dir, ["--untracked-files=all"]);
  const ignored = statusPaths(dir, ["--ignored=traditional"]);
  if (changed === null || ignored === null) {
    return null;
  }
  return [...new Set([...changed, ...ignored])].sort().map((relative) => {
    try {
      const stat = fs.lstatSync(path.join(dir, relative));
      return `${relative} ${stat.size} ${stat.mtimeMs}`;
    } catch {
      return `${relative} gone`;
    }
  });
}

/** The SUSS_ variables, which can change what an extract writes. */
export function sussEnvironment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env)
      .filter(([name]) => name.startsWith("SUSS_"))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** A hash of everything a kept run depends on, given as one plain object. */
export function keptRunKey(parts) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex");
}

/** A hash of what these files say, for a run that depends on the scripts that made it. */
export function printOf(files) {
  return keptRunKey(files.map((file) => fs.readFileSync(file, "utf8")));
}

function keptFiles(root, print, slug, key) {
  const stem = path.join(root, print, `${slug}.${key.slice(0, 16)}`);
  return { summaries: `${stem}.json`, meta: `${stem}.meta.json` };
}

/**
 * The kept run for this key, copied to `outFile`, as `runOnce` would have
 * returned it. Null when nothing is kept, and then `outFile` is untouched.
 */
export function useKept({ root = KEPT_ROOT, print, slug, key, outFile }) {
  const files = keptFiles(root, print, slug, key);
  if (!fs.existsSync(files.summaries) || !fs.existsSync(files.meta)) {
    return null;
  }
  const meta = JSON.parse(fs.readFileSync(files.meta, "utf8"));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.copyFileSync(files.summaries, outFile);
  const now = new Date();
  fs.utimesSync(path.join(root, print), now, now);
  return {
    outFile,
    exit: 0,
    timedOut: false,
    wallMs: meta.wallMs,
    peakBytes: meta.peakBytes,
    summaries: meta.summaries,
    errors: meta.errors,
    stderrTail: "",
    kept: true,
    besideOthers: meta.besideOthers === true,
  };
}

/**
 * Keep the most memory either build needed for an input, whatever its
 * group. It goes beside the builds' folders, so a run that keeps no
 * summaries doesn't count as a build and push another one out.
 */
export function keepPeak({ root = KEPT_ROOT, slug, peakBytes }) {
  const file = path.join(root, `${slug}.peak.json`);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    `${file}.${process.pid}.partial`,
    JSON.stringify({ peakBytes }),
  );
  fs.renameSync(`${file}.${process.pid}.partial`, file);
}

/** The memory a kept file says a run needed. Null when it has none, or another check pruned it. */
function peakIn(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).peakBytes ?? null;
  } catch {
    return null;
  }
}

/** The most memory an input needed in any kept run, of any main build. Null when no run measured it. */
export function storedPeak({ root = KEPT_ROOT, slug }) {
  if (!fs.existsSync(root)) {
    return null;
  }
  const isOfInput = (name) =>
    name.startsWith(`${slug}.`) &&
    /^([0-9a-f]{16}\.meta|peak)\.json$/.test(name.slice(slug.length + 1));
  const peaks = fs
    .readdirSync(root, { recursive: true })
    .filter((name) => isOfInput(path.basename(name)))
    .map((name) => peakIn(path.join(root, name)))
    .filter((peakBytes) => peakBytes !== null);
  return peaks.length === 0 ? null : Math.max(...peaks);
}

/** Keep a run of main's build that finished and wrote its summaries. */
export function keepRun({ root = KEPT_ROOT, print, slug, key, run }) {
  const files = keptFiles(root, print, slug, key);
  fs.mkdirSync(path.dirname(files.summaries), { recursive: true });
  const partial = `${files.summaries}.${process.pid}.partial`;
  fs.copyFileSync(run.outFile, partial);
  fs.renameSync(partial, files.summaries);
  const meta = {
    wallMs: run.wallMs,
    peakBytes: run.peakBytes,
    summaries: run.summaries,
    errors: run.errors,
    besideOthers: run.besideOthers === true,
    keptAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    `${files.meta}.${process.pid}.partial`,
    JSON.stringify(meta),
  );
  fs.renameSync(`${files.meta}.${process.pid}.partial`, files.meta);
}

/** Remove the runs of every main build but the most recently used few, and never `print`'s. */
export function pruneKept({ root = KEPT_ROOT, print, builds = KEPT_BUILDS }) {
  if (!fs.existsSync(root)) {
    return [];
  }
  const byUse = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== print)
    .map((entry) => ({
      name: entry.name,
      usedAt: fs.statSync(path.join(root, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.usedAt - a.usedAt);
  const removed = byUse.slice(Math.max(0, builds - 1)).map((one) => one.name);
  for (const name of removed) {
    fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }
  return removed;
}
