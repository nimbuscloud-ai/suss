/**
 * partialCheck.mjs: walk an app's commits, oldest first, and check that a run
 * reusing the cache writes the summaries a run with an empty cache writes.
 *
 *   node scripts/partialCheck.mjs --app <clone> --commits 30 --extract="-p tsconfig.json -f express"
 *
 * Each commit is extracted twice, once with a cache kept from the commit
 * before and once with an empty one, and the two files are compared byte for
 * byte. Under a commit that differs, the units and fields that differ are
 * listed, and so are errors suss threw in one run only. The run exits 1 when
 * any commit differs or fails.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import {
  binFor,
  fail,
  git,
  heapFlags,
  heapLimit,
  resolveBuild,
} from "./comparisonBuild.mjs";
import { undoWhenStopped } from "./stoppable.mjs";
import { differingUnits } from "./summaryDifference.mjs";
import {
  compareErrors,
  compareOutputs,
  errorLines,
  removeOutput,
  runFailure,
  runSuss,
  seconds,
} from "./summaryRuns.mjs";
import { ROOT } from "./workspacePackages.mjs";

const UNITS_SHOWN = 20;
const FIELDS_SHOWN = 6;

// The walk empties its folder before it starts, so it makes one of its own
// inside whatever --out says.
const FOLDER = "suss-partial-check";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    app: { type: "string" },
    extract: { type: "string" },
    commits: { type: "string", default: "20" },
    at: { type: "string", default: "HEAD" },
    touching: { type: "string" },
    build: { type: "string", default: binFor(ROOT) },
    heap: { type: "string" },
    out: { type: "string", default: os.tmpdir() },
    help: { type: "boolean", short: "h" },
  },
});

const USAGE = `partialCheck.mjs: compare runs that reuse the cache with full ones, over an app's commits

  --app <dir>            a clone of the app. It is copied, and stays at its own commit
  --extract="<args>"     what \`suss extract\` is given in the copy: the packs, and
                         -p tsconfig.json, or --lang and --dir for Python and Ruby
  --commits <n>          how many commits to walk, up to --at (default 20)
  --at <ref>             the last commit to walk (default the clone's HEAD)
  --touching <path>      walk only the commits that change something under this path
  --build <bin.js | ref> the build to check: a CLI's bin.js, or a git ref built in a
                         worktree of its own (default this checkout's)
  --heap <MB>            V8's heap limit for each extract, whatever NODE_OPTIONS says
                         (default ${heapLimit()})
  --out <dir>            where to make ${FOLDER}/<app>, the folder for the copy,
                         the caches and the summaries of each commit that differs
                         (default ${os.tmpdir()})
`;

if (values.help === true) {
  process.stdout.write(USAGE);
  process.exit(0);
}

if (values.app === undefined || values.extract === undefined) {
  fail(`--app and --extract are both needed.\n\n${USAGE}`);
}

const count = Number(values.commits);
if (!Number.isInteger(count) || count < 2) {
  fail(`--commits takes a number of at least 2. It got ${values.commits}.`);
}

const extractArgs = values.extract.split(/\s+/).filter((arg) => arg !== "");
const app = git(["rev-parse", "--show-toplevel"], path.resolve(values.app));
const out = path.resolve(values.out, FOLDER, path.basename(app));
const copy = path.join(out, "app");
const summaries = path.join(out, "summaries");
const caches = path.join(out, "caches");
const keptCache = path.join(caches, "kept");
const emptyCache = path.join(caches, "empty");

// ---------------------------------------------------------------------------
// The copy
// ---------------------------------------------------------------------------

/**
 * Every `node_modules` the clone has, as paths from its root. A folder with a
 * `.git` of its own is another checkout, such as a worktree, and is left out.
 */
function moduleFolders(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === "node_modules") {
      found.push(path.relative(app, full));
      continue;
    }

    const isOurs =
      entry.isDirectory() &&
      entry.name !== ".git" &&
      !fs.existsSync(path.join(full, ".git"));
    if (isOurs) {
      moduleFolders(full, found);
    }
  }
  return found;
}

/**
 * What a package in the copy's `node_modules` links to. A workspace package
 * is the copy's own, so each commit reads the source it had. Any other is
 * the clone's installed one.
 */
function linkTarget(installed) {
  const inside = path.relative(app, fs.realpathSync(installed));
  const isWorkspace =
    !inside.startsWith("..") &&
    !inside.split(path.sep).includes("node_modules");
  return isWorkspace ? path.join(copy, inside) : installed;
}

function linkPackages(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const installed = path.join(from, name);
    if (name.startsWith(".") || !fs.existsSync(installed)) {
      continue;
    }

    if (name.startsWith("@")) {
      linkPackages(installed, path.join(to, name));
      continue;
    }

    fs.symlinkSync(linkTarget(installed), path.join(to, name));
  }
}

/** Puts the copy at a commit, with packages in each folder that has any. */
function checkOut(commit, folders) {
  git(["checkout", "--quiet", "--force", "--detach", commit], copy);
  for (const folder of folders) {
    const to = path.join(copy, folder);
    if (fs.existsSync(path.dirname(to)) && !fs.existsSync(to)) {
      linkPackages(path.join(app, folder), to);
    }
  }
}

// ---------------------------------------------------------------------------
// One commit
// ---------------------------------------------------------------------------

function extractWith(cacheDir, outFile, build, nodeFlags) {
  return runSuss({
    build,
    args: ["extract", ...extractArgs, "--timing", "--cache-dir", cacheDir],
    cwd: copy,
    outFile,
    nodeFlags,
  });
}

function verdict(kept, empty) {
  const failures = Object.entries({ kept, empty })
    .map(([label, run]) => [label, runFailure(run)])
    .filter(([, failure]) => failure !== null);
  if (failures.length > 0) {
    return {
      status: "failed",
      reason: failures.map(([label, f]) => `${label} ${f}`).join("; "),
    };
  }
  const { added: onlyEmpty, inBoth } = compareErrors(kept.errors, empty.errors);
  const { added: onlyKept } = compareErrors(empty.errors, kept.errors);
  const errors = [
    ...errorLines("errors listed only with the kept cache", onlyKept),
    ...errorLines("errors listed only with an empty cache", onlyEmpty),
    ...errorLines("errors suss threw in both", inBoth),
  ];
  if (compareOutputs(kept.outFile, empty.outFile) !== null) {
    return {
      status: "differs",
      errors,
      units: differingUnits(
        readSummaryFile(kept.outFile),
        readSummaryFile(empty.outFile),
      ),
    };
  }
  const sameErrors = onlyKept.length === 0 && onlyEmpty.length === 0;
  return sameErrors
    ? { status: "same", errors }
    : { status: "differs", errors, units: null };
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** `units` is null when the two runs wrote the same summaries and list different errors. */
function whatDiffers(units) {
  if (units === null) {
    return "the errors it lists";
  }
  return units.length === 0
    ? "the order of its units"
    : plural(units.length, "unit", "units");
}

const RESULT_TEXT = {
  same: () => "same",
  differs: ({ units }) => `DIFFERS in ${whatDiffers(units)}`,
  failed: ({ reason }) => `FAILED: ${reason}`,
};

const ONLY_IN = {
  left: "only with the kept cache",
  right: "only with an empty cache",
};

function more(hidden, indent, what) {
  return hidden > 0 ? [`${indent}and ${hidden} more ${what}`] : [];
}

function unitLines({ unit, onlyIn, fields }) {
  if (onlyIn !== undefined) {
    return [`    ${unit}`, `      ${ONLY_IN[onlyIn]}`];
  }
  return [
    `    ${unit}`,
    ...fields
      .slice(0, FIELDS_SHOWN)
      .map(
        ({ field, left, right }) =>
          `      ${field}: ${left} with the kept cache, ${right} with an empty one`,
      ),
    ...more(fields.length - FIELDS_SHOWN, "      ", "fields"),
  ];
}

function row(commit, kept, empty, cache, result) {
  return `${commit.padEnd(12)} ${kept.padStart(9)} ${empty.padStart(9)}  ${result}${cache === "" ? "" : `  (${cache})`}\n`;
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

const pathspec = values.touching === undefined ? [] : ["--", values.touching];
const commits = git(
  [
    "rev-list",
    "--first-parent",
    "--reverse",
    `--max-count=${count}`,
    values.at,
    ...pathspec,
  ],
  app,
)
  .split("\n")
  .filter((line) => line !== "");
if (commits.length < 2) {
  fail(
    `A walk needs two commits, and ${app} has ${plural(commits.length, "commit", "commits")} to walk.`,
  );
}

const build = resolveBuild(values.build, "build");
const heapMb = heapLimit(values.heap);
const nodeFlags = await heapFlags(heapMb);
process.stderr.write(
  `Checking ${build.sha}${build.dirty ? " (dirty)" : ""}, ${build.bin}, over ${commits.length} commits. Each extract has a heap limit of ${heapMb} MB.\n\n`,
);

undoWhenStopped();
for (const dir of [copy, summaries, caches]) {
  fs.rmSync(dir, { recursive: true, force: true });
}
fs.mkdirSync(out, { recursive: true });
git(["clone", "--quiet", "--shared", "--no-checkout", app, copy]);
const folders = moduleFolders(app);

process.stdout.write(row("commit", "kept", "empty", "", "result"));

const statuses = [];
let reused = 0;
for (const commit of commits) {
  const short = commit.slice(0, 10);
  checkOut(commit, folders);
  fs.rmSync(emptyCache, { recursive: true, force: true });
  const keptFile = path.join(summaries, `${short}-kept.json`);
  const emptyFile = path.join(summaries, `${short}-empty.json`);
  const kept = await extractWith(keptCache, keptFile, build, nodeFlags);
  const empty = await extractWith(emptyCache, emptyFile, build, nodeFlags);
  const result = verdict(kept, empty);
  statuses.push(result.status);
  reused += /^(hit|partial)/.test(kept.cache ?? "") ? 1 : 0;

  process.stdout.write(
    row(
      short,
      seconds(kept.wallMs),
      seconds(empty.wallMs),
      kept.cache ?? "",
      RESULT_TEXT[result.status](result),
    ),
  );

  process.stdout.write(
    (result.errors ?? []).map((line) => `${line}\n`).join(""),
  );
  if (result.status === "same") {
    removeOutput(keptFile);
    removeOutput(emptyFile);
  }

  if (result.status === "differs") {
    const units = result.units ?? [];
    const lines = [
      ...units.slice(0, UNITS_SHOWN).flatMap(unitLines),
      ...more(units.length - UNITS_SHOWN, "    ", "units"),
      `    ${keptFile}`,
      `    ${emptyFile}`,
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    // A wrong answer stays in the kept cache, and every later commit would
    // report it again.
    fs.rmSync(keptCache, { recursive: true, force: true });
    fs.renameSync(emptyCache, keptCache);
  }
}

for (const dir of [copy, caches]) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const tally = (status) => statuses.filter((one) => one === status).length;
process.stdout.write(
  `\n${commits.length} commits: ${tally("same")} the same, ${tally("differs")} different, ${tally("failed")} failed. ${reused} of them reused the cache.\n`,
);
if (reused === 0) {
  fail("No commit reused the cache, so this run didn't check anything.");
}

if (tally("same") !== commits.length) {
  process.exit(1);
}
