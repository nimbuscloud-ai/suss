/**
 * byteCheck.mjs: extract the same inputs with two builds of suss and say
 * whether they wrote the same summaries, byte for byte.
 *
 *   npm run byte-check                            origin/main's build against this checkout's
 *   node scripts/byteCheck.mjs --quick            leave out the field apps
 *   node scripts/byteCheck.mjs --self             origin/main's build against itself
 *   node scripts/byteCheck.mjs --extra all        add the apps for one library each
 *   node scripts/byteCheck.mjs --main <bin.js | ref> --branch <bin.js>
 *
 * Several inputs run at once, as far as memory and shared clones allow.
 * Each extract runs with --no-cache and prints its time and peak memory.
 * Under an input that differs, `suss inspect --diff` says what changed.
 * The run exits non-zero when any input differs or fails, or when suss
 * threw an error on it that main's build doesn't list. CONTRIBUTING.md
 * has the details: which build is which, field clones, and --expect.
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { roomOn, runTogether } from "./appsTogether.mjs";
import {
  EXTRA_INPUTS,
  FIELD_INPUTS,
  FIXTURE_INPUTS,
  SELF_INPUTS,
} from "./byteCheckInputs.mjs";
import {
  binFor,
  buildFromBin,
  fail,
  heapFlags,
  heapLimit,
  resolveBuild,
} from "./comparisonBuild.mjs";
import { joinParts, problemsIn, readParts } from "./joinReports.mjs";
import {
  cloneState,
  KEPT_GROUPS,
  keepPeak,
  keepRun,
  keptRunKey,
  printOf,
  pruneKept,
  storedPeak,
  sussEnvironment,
  useKept,
} from "./keptMainRuns.mjs";
import { loadPerCore, percent, settle } from "./machineLoad.mjs";
import {
  hide,
  restoreHidden,
  runCommand,
  undoWhenStopped,
} from "./stoppable.mjs";
import {
  compareErrors,
  compareOutputs,
  errorLines,
  megabytes,
  runFailure,
  runSuss,
  seconds,
} from "./summaryRuns.mjs";
import { ROOT } from "./workspacePackages.mjs";

// The first-run scorecard apps, then the apps that each exercise one
// library, which stay out of the scorecard so its count stays comparable.
const REPO_LISTS = ["repos.json", "libraryRepos.json"].map((name) =>
  path.join(ROOT, "tools", "first-run", name),
);

// Long enough to name every unit a typical change moves, and short enough
// that one input's report does not push the rest of the table off screen.
const DIFF_BUDGET = 4000;
const INSPECT_TIMEOUT_MS = 5 * 60 * 1000;

// Another extract running beside a field app slows both, so each field
// app waits a while for the load to fall first.
const FIELD_LOAD_PER_CORE = 0.5;
const FIELD_SETTLE_MS = 5 * 60 * 1000;

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    main: { type: "string", default: "origin/main" },
    branch: { type: "string" },
    self: { type: "boolean" },
    "fresh-main": { type: "boolean" },
    fetch: { type: "boolean" },
    "build-only": { type: "boolean" },
    quick: { type: "boolean" },
    extra: { type: "string" },
    only: { type: "string" },
    names: { type: "string" },
    join: { type: "string" },
    expect: { type: "string" },
    diff: { type: "string" },
    together: { type: "string" },
    heap: { type: "string" },
    "no-wait": { type: "boolean" },
    out: {
      type: "string",
      default: path.join(os.tmpdir(), "suss-byte-check"),
    },
    "repos-dir": {
      type: "string",
      default: path.join(os.homedir(), ".cache", "suss-first-run", "repos"),
    },
    list: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const USAGE = `byteCheck.mjs: extract the same inputs with two builds and compare the summaries

  --main <bin.js | ref>  the build to compare against: a CLI's bin.js, or a git
                         ref built in a worktree of its own (default origin/main)
  --branch <bin.js>      the build under test (default this checkout's)
  --self                 compare the main build with itself
  --fresh-main           extract the field apps with main's build again, instead of
                         copying what an earlier run with the same build kept
  --fetch                git fetch origin before building a ref
  --build-only           build --main and print where its CLI is, then stop
  --quick                leave out the field apps
  --extra <a,b | all>    add apps that each exercise one library: ${EXTRA_INPUTS.map((i) => i.name).join(", ")}
  --only <a,b>           run the inputs whose name contains one of these
  --names <a,b>          run the inputs with exactly these names, to split a run into parts
  --join <dir>           join the parts in this folder, one folder per part, into --out
                         as if one run had read them all. Give it that run's --quick,
                         --extra and --only. It stops when an input is missing or the
                         parts compared different builds
  --expect <text>        refuse to run unless only the branch's dist contains <text>
  --diff <chars | off>   how many characters of the branch's \`suss inspect --diff\` to
                         print under an input that differs (default ${DIFF_BUDGET}), or off
  --together <n>         how many inputs may run at once (default ${roomOn().limit} here, a third
                         of the cores). Fewer run when memory is short. The report is
                         the same with 1, whose times mean something
  --heap <MB>            V8's heap limit for each extract, whatever NODE_OPTIONS says
                         (default ${heapLimit()}, which every input fits in)
  --no-wait              with --together 1, start each app without waiting for the
                         machine to be idle. The times then mean less
  --out <dir>            where both builds write their summaries (default ${path.join(os.tmpdir(), "suss-byte-check")})
  --repos-dir <dir>      the first-run clones (default ~/.cache/suss-first-run/repos)
  --list                 print each input's command and stop
`;

if (values.help === true) {
  process.stdout.write(USAGE);
  process.exit(0);
}

/** How many characters of `inspect --diff` to print, or null to print none. */
function diffBudget(text) {
  if (text === undefined) {
    return DIFF_BUDGET;
  }
  if (text === "off") {
    return null;
  }
  const budget = Number(text);
  if (!Number.isInteger(budget) || budget <= 0) {
    fail(
      `--diff takes a number of characters, such as --diff 8000, or off. It got ${text}.`,
    );
  }
  return budget;
}

const diffChars = diffBudget(values.diff);

/** What may run at once: the limit asked for, or the one that suits this machine. */
function roomFor(text) {
  const room = roomOn();
  if (text === undefined) {
    return room;
  }
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit <= 0) {
    fail(
      `--together takes a number of apps, such as --together 2. It got ${text}.`,
    );
  }
  return { ...room, limit };
}

const room = roomFor(values.together);
const heapMb = heapLimit(values.heap);

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

/** Every built JavaScript file the CLI can load from this build. */
function distFiles(build) {
  const root =
    build.dir === null
      ? path.resolve(path.dirname(build.bin), "..", "..")
      : path.join(build.dir, "packages");
  const files = [];
  collectDistFiles(root, false, files);
  return files.sort();
}

function collectDistFiles(dir, insideDist, files) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDistFiles(full, insideDist || entry.name === "dist", files);
      continue;
    }
    if (insideDist && /\.[cm]?js$/.test(entry.name)) {
      files.push(full);
    }
  }
}

/** A short hash of a build's dist, so a run can tell two builds apart. */
function fingerprint(files) {
  const hash = crypto.createHash("sha256");
  for (const file of files) {
    hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex").slice(0, 12);
}

function containsText(files, text) {
  return files.some((file) => fs.readFileSync(file, "utf8").includes(text));
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

function selectedInputs() {
  const all = [
    ...FIXTURE_INPUTS,
    ...SELF_INPUTS,
    ...(values.quick === true ? [] : FIELD_INPUTS),
    ...extraInputs(),
  ];
  if (values.names !== undefined) {
    return inputsCalled(values.names, all);
  }
  if (values.only === undefined) {
    return all;
  }
  const wanted = values.only.split(",").map((s) => s.trim());
  return all.filter((input) => wanted.some((w) => input.name.includes(w)));
}

/**
 * The inputs with exactly these names. Some names are part of others, so
 * `--only` could put one input into two parts of a run.
 */
function inputsCalled(text, all) {
  if (values.only !== undefined) {
    fail("--names and --only both choose the inputs. Give one of them.");
  }
  const wanted = text.split(",").map((s) => s.trim());
  const unknown = wanted.filter((w) => !all.some((input) => input.name === w));
  if (unknown.length > 0) {
    fail(
      `No input is called ${unknown.join(", ")}. --list prints the names, and --extra all adds the apps for one library each.`,
    );
  }
  return all.filter((input) => wanted.includes(input.name));
}

function extraInputs() {
  if (values.extra === undefined) {
    return [];
  }
  if (values.extra === "all") {
    return EXTRA_INPUTS;
  }
  const wanted = values.extra.split(",").map((s) => s.trim());
  const unknown = wanted.filter(
    (w) => !EXTRA_INPUTS.some((input) => input.name === w),
  );
  if (unknown.length > 0) {
    fail(
      `No extra input named ${unknown.join(", ")}. Known: ${EXTRA_INPUTS.map((i) => i.name).join(", ")}.`,
    );
  }
  return EXTRA_INPUTS.filter((input) => wanted.includes(input.name));
}

/** Fixture directories the input list does not cover. */
function fixturesWithoutInput() {
  const covered = new Set(
    FIXTURE_INPUTS.map((input) => input.name.split("/")[1]),
  );
  return fs
    .readdirSync(path.join(ROOT, "fixtures"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !covered.has(entry.name))
    .map((entry) => entry.name);
}

function slugOf(input) {
  return input.name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

function resolveOptions(value, base) {
  if (Array.isArray(value)) {
    return value.map((item) => resolveOptions(item, base));
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (typeof value.inBase === "string") {
    return path.join(base, value.inBase);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      resolveOptions(item, base),
    ]),
  );
}

/** The input's arguments, with each `withConfig` and `withTsconfig` written to a file. */
function argumentsFor(input, base) {
  const configDir = path.join(values.out, "configs", slugOf(input));
  return input.args.map((arg) => {
    if (typeof arg === "string") {
      return arg;
    }
    const isTsconfig = arg.tsconfig !== undefined;
    fs.mkdirSync(configDir, { recursive: true });
    const file = path.join(
      configDir,
      isTsconfig ? "tsconfig.json" : `suss.${arg.pack}.json`,
    );
    const contents = resolveOptions(arg.tsconfig ?? arg.options, base);
    fs.writeFileSync(file, `${JSON.stringify(contents, null, 2)}\n`);
    return isTsconfig ? file : `${arg.pack}=${file}`;
  });
}

function describeArg(arg) {
  if (typeof arg === "string") {
    return arg;
  }
  return arg.tsconfig === undefined
    ? `${arg.pack}=${JSON.stringify(arg.options)}`
    : JSON.stringify(arg.tsconfig);
}

// ---------------------------------------------------------------------------
// Field clones
// ---------------------------------------------------------------------------

const PINNED = new Map(
  REPO_LISTS.flatMap((file) =>
    JSON.parse(fs.readFileSync(file, "utf8")).map((entry) => [
      entry.name,
      { ...entry, list: path.relative(ROOT, file) },
    ]),
  ),
);

function headOf(dir) {
  const res = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
  });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** Where the clone is, or why it cannot be read at its pinned commit. */
function cloneOf(input) {
  const pinned = PINNED.get(input.repo);
  if (pinned === undefined) {
    return {
      problem: `${input.repo} is in neither tools/first-run/repos.json nor tools/first-run/libraryRepos.json`,
    };
  }
  const dir = path.join(values["repos-dir"], input.repo);
  if (!fs.existsSync(dir)) {
    return {
      problem:
        `no clone at ${dir}. Make one with \`npx tsx tools/first-run/src/run.ts ` +
        `--work <dir> --cli <suss> --repos ${pinned.list} --only ${input.repo}\`, where <dir>/repos is ${values["repos-dir"]}`,
    };
  }
  const head = headOf(dir);
  if (head !== pinned.commit) {
    return {
      problem:
        `the clone is at ${head?.slice(0, 10) ?? "no commit"}, not the pinned ${pinned.commit.slice(0, 10)}. ` +
        "A first-run may be reading its parent commit right now",
    };
  }
  return { dir, commit: pinned.commit };
}

// ---------------------------------------------------------------------------
// One extract
// ---------------------------------------------------------------------------

function outFileOf(input, build) {
  return path.join(values.out, build.label, `${slugOf(input)}.json`);
}

function runOnce(input, build, base, args, nodeFlags) {
  const command = input.command ?? "extract";
  const cache = command === "extract" ? ["--no-cache"] : [];
  return runSuss({
    build,
    args: [command, ...args, ...cache],
    cwd: base,
    outFile: outFileOf(input, build),
    nodeFlags,
  });
}

/**
 * What the branch build's `inspect --diff` says changed between the two
 * summaries, as lines to print. The branch build reads them because
 * main's may not know the branch's summary format.
 */
async function changeReport(build, left, right, budget, nodeFlags) {
  const res = await runCommand(
    process.execPath,
    [
      ...nodeFlags,
      build.bin,
      "inspect",
      "--diff",
      left,
      right,
      "--budget",
      String(budget),
    ],
    { timeoutMs: INSPECT_TIMEOUT_MS },
  );
  if (res.timedOut || res.error !== undefined) {
    const why = res.timedOut
      ? `timed out after ${seconds(INSPECT_TIMEOUT_MS)}`
      : res.error.message;
    return [`inspect --diff failed: ${why}`];
  }
  if (res.status !== 0) {
    const tail = res.stderr.trim().split("\n").at(-1) ?? "";
    return [`inspect --diff exited ${res.status}: ${tail}`];
  }
  const report = res.stdout.trimEnd();
  if (report === "") {
    return ["inspect --diff printed nothing"];
  }
  return report.split("\n");
}

async function prepare(input, base) {
  if (input.prepare === undefined) {
    return null;
  }
  const [command, ...args] = input.prepare;
  const res = await runCommand(command, args, { cwd: base });
  if (res.status !== 0) {
    const tail = res.stderr.trim().split("\n").slice(-4).join(" ");
    return `${input.prepare.join(" ")} failed: ${tail}`;
  }
  return null;
}

/** What the two runs of one input amount to. */
function verdict(runs, base) {
  const failures = [...runs]
    .map(([label, run]) => [label, runFailure(run)])
    .filter(([, failure]) => failure !== null);
  if (failures.length > 0) {
    return {
      status: "failed",
      reason: failures.map(([label, f]) => `${label} ${f}`).join("; "),
    };
  }
  if (base.commit !== undefined && headOf(base.dir) !== base.commit) {
    return {
      status: "moved",
      reason: "the clone changed commit during the run",
    };
  }
  const [left, right] = [...runs.values()];
  const errors = compareErrors(left.errors, right.errors);
  if (errors.added.length > 0) {
    return { status: "threw", errors };
  }
  const diff = compareOutputs(left.outFile, right.outFile);
  return diff === null
    ? { status: "identical", errors }
    : { status: "differs", diff, errors };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** A run's time, marked when other apps ran beside it. */
function timeOf(run) {
  return `${seconds(run.wallMs)}${run.besideOthers ? "~" : ""}`;
}

const RESULT_TEXT = {
  identical: () => "identical",
  differs: (r) => `DIFFERS at byte ${r.diff.offset}, line ${r.diff.line}`,
  threw: (r) =>
    `THREW ${r.errors.added.length} error${r.errors.added.length === 1 ? "" : "s"} main doesn't list`,
  failed: (r) => `FAILED: ${r.reason}`,
  missing: (r) => `NOT CHECKED: ${r.reason}`,
  moved: (r) => `NOT CHECKED: ${r.reason}`,
  skipped: (r) => `skipped: ${r.reason}`,
};

const FAILING = new Set(["differs", "threw", "failed", "missing", "moved"]);

/** One line of the table: time and peak memory for each build, then the result. */
function row(name, summaries, cells, result) {
  const columns = [...cells, "", "", "", ""]
    .slice(0, 4)
    .map((cell) => cell.padStart(10))
    .join(" ");
  return `${name.padEnd(44)} ${String(summaries ?? "").padStart(9)} ${columns}  ${result}\n`;
}

function headerRow(branchLabel) {
  return row(
    "input",
    "summaries",
    ["main", branchLabel, "main mem", `${branchLabel} mem`],
    "result",
  );
}

/** What the table says about one input: its line, then its errors and where the outputs part. */
function textOf(result, branchLabel) {
  const outcome = RESULT_TEXT[result.status](result);
  if (result.runs === undefined) {
    return row(result.name, null, [], outcome);
  }
  const [mainRun, branchRun] = Object.values(result.runs);
  const summaries =
    mainRun.summaries === branchRun.summaries
      ? mainRun.summaries
      : `${mainRun.summaries}/${branchRun.summaries}`;
  const keptMark = mainRun.kept ? "*" : "";
  const cells = [
    `${timeOf(mainRun)}${keptMark}`,
    timeOf(branchRun),
    `${megabytes(mainRun.peakBytes)}${keptMark}`,
    megabytes(branchRun.peakBytes),
  ];
  const text = [
    row(result.name, summaries, cells, outcome),
    ...[
      ...errorLines(`errors only ${branchLabel} lists`, result.errors?.added),
      ...errorLines("errors suss threw in both", result.errors?.inBoth),
    ].map((line) => `${line}\n`),
  ];
  if (result.status === "differs") {
    text.push(
      `    main:   ${result.diff.context[0]}\n    ${branchLabel}: ${result.diff.context[1]}\n`,
    );
  }
  return text.join("");
}

/** Removes what an earlier run left in `--out`, so nothing of it mixes with this one. */
function emptyOut(builds) {
  for (const folder of [...builds.map((build) => build.label), "configs"]) {
    fs.rmSync(path.join(values.out, folder), { recursive: true, force: true });
  }
}

/** Writes report.json, prints the totals under the table, and gives back the exit code. */
function finish({ builds, dist, nodeFlags, results }) {
  const counts = {};
  for (const result of results) {
    counts[result.status] = (counts[result.status] ?? 0) + 1;
  }
  fs.mkdirSync(values.out, { recursive: true });
  fs.writeFileSync(
    path.join(values.out, "report.json"),
    `${JSON.stringify({ builds, dist, nodeFlags, results }, null, 2)}\n`,
  );
  const tally = Object.entries(counts)
    .map(([status, count]) => `${count} ${status}`)
    .join(", ");
  const folders = builds.map((build) => path.join(values.out, build.label));
  process.stdout.write(
    `\n${results.length} inputs: ${tally}. Summaries are in ${folders.join(" and ")}.\n`,
  );
  const keptCount = results.filter((result) => result.runs?.main?.kept).length;
  if (keptCount > 0) {
    process.stdout.write(
      `* main's summaries for ${keptCount} inputs came from an earlier run of the same build on the same clones, with that run's time and memory. --fresh-main extracts them again.\n`,
    );
  }
  if (
    results.some((result) =>
      Object.values(result.runs ?? {}).some((run) => run.besideOthers),
    )
  ) {
    process.stdout.write(
      "~ this app ran beside others, so its time says little about the build. --together 1 runs one app at a time.\n",
    );
  }
  return results.some((result) => FAILING.has(result.status)) ? 1 : 0;
}

/** Joins the parts of a run over `inputs` that several machines shared. Gives back the exit code. */
function joinRuns(dir, inputs) {
  const names = inputs.map((input) => input.name);
  const parts = readParts(dir);
  const out = path.resolve(values.out);
  if (parts.some((part) => path.resolve(part.folder) === out)) {
    fail(`--out is one of the parts in ${dir}. Give it another folder.`);
  }
  const problems = problemsIn(parts, names);
  if (problems.length > 0) {
    fail(
      `The parts in ${dir} don't add up to one run, so nothing was written:\n  ${problems.join("\n  ")}`,
    );
  }

  emptyOut(parts[0].report.builds);
  const report = joinParts({ parts, names, out });
  const branchLabel = report.builds[1].label;
  process.stdout.write(headerRow(branchLabel));
  for (const result of report.results) {
    process.stdout.write(textOf(result, branchLabel));
  }
  return finish(report);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const missingFixtures = fixturesWithoutInput();
if (missingFixtures.length > 0) {
  fail(
    `These fixtures have no input in scripts/byteCheckInputs.mjs: ${missingFixtures.join(", ")}. ` +
      "Add each one with the packs its tests use.",
  );
}

const inputs = selectedInputs();
if (inputs.length === 0) {
  fail(`No input matches --only ${values.only}.`);
}

if (values.list === true) {
  for (const input of inputs) {
    const command = input.command ?? "extract";
    const hiding =
      input.hiding === undefined ? "" : `, hiding ${input.hiding.join(", ")}`;
    process.stdout.write(
      `${input.name}\n    ${input.group}: suss ${command} ${input.args.map(describeArg).join(" ")}${hiding}\n`,
    );
  }
  process.exit(0);
}

if (values.join !== undefined) {
  process.exit(joinRuns(values.join, inputs));
}

const main = resolveBuild(values.main, "main", {
  fetch: values.fetch === true,
});
if (values["build-only"] === true) {
  process.stdout.write(`${main.bin}\n`);
  process.exit(0);
}

const branch =
  values.self === true
    ? { ...main, label: "again" }
    : buildFromBin(path.resolve(values.branch ?? binFor(ROOT)), "branch");
if (!fs.existsSync(branch.bin)) {
  fail(`No CLI at ${branch.bin}. Run \`npm run build\` first.`);
}
const builds = [main, branch];

const mainDist = distFiles(main);
const branchDist = values.self === true ? mainDist : distFiles(branch);
if (values.expect !== undefined) {
  if (values.self === true) {
    fail("--expect compares two builds, and --self runs one.");
  }
  const onlyBranch =
    containsText(branchDist, values.expect) &&
    !containsText(mainDist, values.expect);
  if (!onlyBranch) {
    fail(
      `Expected "${values.expect}" in the branch's dist and not in main's. ` +
        "One of the two builds is not the one you meant. Rebuild it and run again.",
    );
  }
}

const prints = [fingerprint(mainDist), fingerprint(branchDist)];
for (const [i, build] of builds.entries()) {
  process.stderr.write(
    `${build.label.padEnd(10)} ${build.sha}${build.dirty ? " (dirty)" : ""}, dist ${prints[i]}, ${build.bin}\n`,
  );
}
if (values.self !== true && prints[0] === prints[1]) {
  process.stderr.write(
    "note: both builds have the same dist. Unless the branch changes nothing that is built, one of them was not rebuilt.\n",
  );
}

// Both builds read suss's own packages from main's checkout, so a package
// the branch edits does not differ by its own edit.
const selfRoot = main.dir ?? ROOT;
if (main.dir === null && inputs.some((input) => input.group === "self")) {
  process.stderr.write(
    "note: the main build is not a checkout, so suss's own packages are read from this one. A package the branch edits differs by its own edit.\n",
  );
}

const BASE_OF = {
  fixtures: () => ({ dir: ROOT }),
  self: () => ({ dir: selfRoot }),
  field: cloneOf,
  extra: cloneOf,
};

/** The folder an input reads, whether or not a clone is there yet. */
function folderOf(input) {
  return KEPT_GROUPS.has(input.group)
    ? path.join(values["repos-dir"], input.repo)
    : BASE_OF[input.group](input).dir;
}

undoWhenStopped();
for (const input of inputs) {
  restoreHidden(folderOf(input), input.hiding);
}

// A run of main against itself checks that extraction gives the same
// summaries twice, so both sides have to extract.
const keeping = values.self !== true;
const KEEPING_SCRIPTS = printOf(
  ["byteCheck.mjs", "keptMainRuns.mjs", "stoppable.mjs", "summaryRuns.mjs"].map(
    (name) => path.join(import.meta.dirname, name),
  ),
);
if (keeping) {
  pruneKept({ print: prints[0] });
}

/** Everything main's extract of a field app reads, as `keptMainRuns.mjs` keys it. */
function keptKeyOf(input, base) {
  const state = cloneState(base.dir);
  if (state === null) {
    return null;
  }
  return keptRunKey({
    sha: main.sha,
    dist: prints[0],
    node: process.version,
    nodeFlags,
    command: input.command ?? "extract",
    args: input.args,
    hiding: input.hiding ?? [],
    prepare: input.prepare ?? [],
    dir: base.dir,
    commit: base.commit,
    state,
    env: sussEnvironment(),
    scripts: KEEPING_SCRIPTS,
  });
}

emptyOut(builds);

const nodeFlags = await heapFlags(heapMb);
const together =
  room.limit === 1 ? "one at a time" : `up to ${room.limit} together`;
process.stderr.write(
  `Comparing ${inputs.length} inputs, ${together}, on ${os.cpus().length} cores, load ${percent(loadPerCore())} per core. Each extract has a heap limit of ${heapMb} MB.\n\n`,
);
process.stdout.write(headerRow(branch.label));

/** Extracts one input with both builds. Gives back its result and the lines the report prints for it. */
async function check({ input, index }, hadCompany) {
  const base = BASE_OF[input.group](input);
  const result = { name: input.name, group: input.group };
  if (base.problem !== undefined) {
    result.status = input.group === "extra" ? "skipped" : "missing";
    result.reason = base.problem;
    return { result, text: textOf(result, branch.label) };
  }

  // Waiting for an idle machine makes a time worth reading, and an app that
  // runs beside others has no such time.
  if (KEPT_GROUPS.has(input.group) && room.limit === 1) {
    result.loadPerCore = await settle({
      maxLoadPerCore: FIELD_LOAD_PER_CORE,
      limitMs: values["no-wait"] === true ? 0 : FIELD_SETTLE_MS,
    });
    process.stderr.write(
      `  ${input.name}: load ${percent(result.loadPerCore)} per core\n`,
    );
  }

  const prepared = await prepare(input, base.dir);
  if (prepared !== null) {
    result.status = "failed";
    result.reason = prepared;
    return { result, text: textOf(result, branch.label) };
  }

  const args = argumentsFor(input, base.dir);
  const keptKey =
    keeping && KEPT_GROUPS.has(input.group) ? keptKeyOf(input, base) : null;
  const kept =
    keptKey === null || values["fresh-main"] === true
      ? null
      : useKept({
          print: prints[0],
          slug: slugOf(input),
          key: keptKey,
          outFile: outFileOf(input, main),
        });
  // Alternating which build goes first keeps a warm file cache from
  // landing on one side every time.
  const order = (index % 2 === 0 ? builds : [branch, main]).filter(
    (build) => kept === null || build !== main,
  );
  const restore = hide(base.dir, input.hiding);
  const byLabel = new Map();
  try {
    for (const build of order) {
      const run = await runOnce(input, build, base.dir, args, nodeFlags);
      byLabel.set(build.label, run);
    }
  } finally {
    restore();
  }
  for (const run of byLabel.values()) {
    run.besideOthers = hadCompany();
  }
  if (kept !== null) {
    byLabel.set(main.label, kept);
  }
  const runs = new Map(
    builds.map((build) => [build.label, byLabel.get(build.label)]),
  );
  Object.assign(result, verdict(runs, base));
  result.runs = Object.fromEntries(runs);

  const [mainRun, branchRun] = runs.values();
  if (
    keptKey !== null &&
    kept === null &&
    result.status !== "moved" &&
    runFailure(mainRun) === null
  ) {
    keepRun({
      print: prints[0],
      slug: slugOf(input),
      key: keptKey,
      run: mainRun,
    });
  }
  const peakBytes = Math.max(mainRun.peakBytes ?? 0, branchRun.peakBytes ?? 0);
  if (keeping && result.status !== "failed" && peakBytes > 0) {
    keepPeak({ slug: slugOf(input), peakBytes });
  }
  const text = textOf(result, branch.label);
  if (result.status !== "differs" || diffChars === null) {
    return { result, text };
  }
  const report = await changeReport(
    branch,
    mainRun.outFile,
    branchRun.outFile,
    diffChars,
    nodeFlags,
  );
  const indented = report.map((line) => (line === "" ? "" : `    ${line}`));
  return { result, text: `${text}\n${indented.join("\n")}\n\n` };
}

const apps = inputs.map((input, index) => ({
  input,
  index,
  folder: folderOf(input),
  // A clone is read by one input at a time. The checkout's own inputs only
  // read it, apart from those that hide or generate something there.
  alone:
    KEPT_GROUPS.has(input.group) ||
    input.hiding !== undefined ||
    input.prepare !== undefined,
  peakBytes: storedPeak({ slug: slugOf(input) }),
}));
const results = [];
await runTogether(apps, room, check, ({ result, text }) => {
  results.push(result);
  process.stdout.write(text);
});

process.exitCode = finish({ builds, dist: prints, nodeFlags, results });
