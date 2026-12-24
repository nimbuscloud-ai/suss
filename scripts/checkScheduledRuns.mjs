/**
 * checkScheduledRuns.mjs: stop a release when the nightly Fuzz run or the
 * weekly Corpus run found a problem.
 *
 * Neither runs on a pull request, so a commit can pass CI while one of
 * them fails. A run on the commit being released counts first, whoever
 * started it. Without one, the last run on main counts.
 *
 *   node scripts/checkScheduledRuns.mjs
 *   RELEASE_ANYWAY="<why>" node scripts/checkScheduledRuns.mjs
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { COUNTS_FILE } from "./corpusCounts.mjs";

/**
 * The limits leave room for a missed night and for a Sunday that starts
 * late. Past them the schedule itself has stopped, and the last result
 * says nothing about what was merged since.
 */
const CHECKS = [
  { name: "Fuzz", workflow: "fuzz.yml", maxAgeDays: 3 },
  {
    name: "Corpus",
    workflow: "corpus.yml",
    maxAgeDays: 10,
    changesIn: changesInCorpusRun,
  },
];

/** How a run ends that never got to an answer, so the one before it counts. */
const NO_ANSWER = new Set(["cancelled", "skipped", "neutral", "stale"]);

const DAY_MS = 24 * 60 * 60 * 1000;

const stop = (text) => ({ stops: true, text });

/** What the runs of one workflow say about releasing `commit`, and whether each line stops the release. */
export function reportOn(check, runs, { commit, now }) {
  const { name, maxAgeDays } = check;
  const answers = runs
    .filter(({ conclusion }) => !NO_ANSWER.has(conclusion))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const onCommit = answers.find(({ headSha }) => headSha === commit);
  if (onCommit !== undefined && onCommit.status !== "completed") {
    return [
      stop(`${name} hasn't finished on this commit yet: ${onCommit.url}`),
    ];
  }

  const last =
    onCommit ??
    answers.find(
      ({ status, headBranch }) =>
        status === "completed" && headBranch === "main",
    );
  if (last === undefined) {
    return [stop(`GitHub doesn't list a finished ${name} run on main.`)];
  }

  const report = last.conclusion === "success" ? [] : reportOnRed(check, last);
  const days = Math.floor((now - Date.parse(last.createdAt)) / DAY_MS);
  if (onCommit === undefined && days > maxAgeDays) {
    report.push(
      stop(
        `The last ${name} run on main is ${days} days old, and the limit is ${maxAgeDays}: ${last.url}`,
      ),
    );
  }
  return report;
}

/** A Corpus run is red for a count that rose too, and that only waits for somebody to record it. */
function reportOnRed({ name, changesIn = () => [] }, last) {
  const changes = changesIn(last).map(({ change, message }) => ({
    stops: change !== "rose",
    text: message,
  }));
  return [
    {
      stops: changes.length === 0 || changes.some(({ stops }) => stops),
      text: `The last ${name} run ended with "${last.conclusion}": ${last.url}`,
    },
    ...changes,
  ];
}

/** What changed in a Corpus run, from the file it uploads. A run that broke before it counted has no file. */
function changesInCorpusRun({ databaseId }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-counts-"));
  const artifact = ["--name", "corpus-counts", "--dir", dir];
  try {
    run("gh", ["run", "download", String(databaseId), ...artifact]);
    const file = path.join(dir, COUNTS_FILE);
    return JSON.parse(fs.readFileSync(file, "utf8")).changes;
  } catch (err) {
    const message = `Couldn't read which counts changed in it. ${err.message}`;
    return [{ change: "unread", message }];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(command, args) {
  const res = spawnSync(command, args, { encoding: "utf8" });
  if (res.status !== 0) {
    const said = res.error?.message ?? res.stderr.trim();
    throw new Error(`${command} ${args.slice(0, 2).join(" ")} failed: ${said}`);
  }
  return res.stdout.trim();
}

function runsOf(workflow, commit) {
  const fields =
    "databaseId,status,conclusion,createdAt,headBranch,headSha,url";
  const listed = (...filter) =>
    JSON.parse(
      run("gh", [
        "run",
        "list",
        "--workflow",
        workflow,
        ...filter,
        "--json",
        fields,
      ]),
    );
  return [...listed("--commit", commit), ...listed("--branch", "main")];
}

/** A question GitHub didn't answer stops the release too, since the run may be red. */
function reportNow(check, commit) {
  try {
    const runs = runsOf(check.workflow, commit);
    return reportOn(check, runs, { commit, now: Date.now() });
  } catch (err) {
    return [
      stop(`Couldn't ask GitHub for the ${check.name} runs. ${err.message}`),
    ];
  }
}

/** GitHub lists a line that starts like this at the top of the run's page. */
function annotate(level, text) {
  const prefix = process.env.GITHUB_ACTIONS === "true" ? `::${level}::` : "";
  console.log(`${prefix}${text}`);
}

function main() {
  const commit = run("git", ["rev-parse", "HEAD"]);
  const report = CHECKS.flatMap((check) => reportNow(check, commit));
  const reason = (process.env.RELEASE_ANYWAY ?? "").trim();
  const levelOfStop = reason === "" ? "error" : "warning";
  for (const { stops, text } of report) {
    annotate(stops ? levelOfStop : "notice", text);
  }

  if (!report.some(({ stops }) => stops)) {
    console.log("The Fuzz and Corpus runs don't stop this release.");
    return;
  }

  if (reason !== "") {
    annotate("warning", `Releasing anyway: ${reason}`);
    return;
  }

  console.log(
    "Start the workflow by hand on this commit once it's fixed, or give the release's `release-anyway` input a reason.",
  );
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
