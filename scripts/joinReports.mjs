/**
 * joinReports.mjs: put the reports of a byte check that ran in parts into
 * one folder, as if one run had read every input.
 *
 * Reading every app takes longer than one machine should need, so several
 * machines each read some of them. A joined report that leaves out an app
 * looks the same as a complete one, so byteCheck.mjs asks `problemsIn`
 * first and writes nothing when it lists anything.
 */
import fs from "node:fs";
import path from "node:path";

/** Every folder in `dir`, with the report its run wrote. The report is null when the run didn't finish. */
export function readParts(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const folder = path.join(dir, name);
      const file = path.join(folder, "report.json");
      const report = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : null;
      return { name, folder, report };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What every part has to agree on: the two builds and the flags they ran with. */
function comparisonOf({ builds, dist, nodeFlags }) {
  const sides = builds.map(
    ({ label, sha, dirty }, i) =>
      `${label} ${sha}${dirty ? " (dirty)" : ""}, dist ${dist[i]}`,
  );
  return [...sides, ...nodeFlags].join(", ");
}

/** The statuses of an input whose clone wasn't there, so neither build read it. */
const UNREAD = new Set(["missing", "skipped"]);

/** The statuses whose summaries someone will open. */
const WITH_CHANGES = new Set(["differs", "threw"]);

function fileIn(folder, label, run) {
  return path.join(folder, label, path.basename(run.outFile));
}

function problemsOfResult(part, result) {
  if (UNREAD.has(result.status)) {
    return [`${part.name} didn't read ${result.name}: ${result.reason}`];
  }
  if (!WITH_CHANGES.has(result.status)) {
    return [];
  }
  return Object.entries(result.runs)
    .filter(([label, run]) => !fs.existsSync(fileIn(part.folder, label, run)))
    .map(
      ([label]) =>
        `${part.name} has no summaries of ${label} for ${result.name}`,
    );
}

/** Which of the inputs that were asked for no part read, or more than one did. */
function problemsOfCoverage(parts, names) {
  const readBy = new Map(names.map((name) => [name, []]));
  const problems = [];
  for (const part of parts) {
    for (const { name } of part.report.results) {
      const readers = readBy.get(name);
      if (readers === undefined) {
        problems.push(`${part.name} read ${name}, which wasn't asked for`);
        continue;
      }

      readers.push(part.name);
    }
  }

  const unread = names.filter((name) => readBy.get(name).length === 0);
  if (unread.length > 0) {
    problems.push(`no part read ${unread.join(", ")}`);
  }
  for (const [name, readers] of readBy) {
    if (readers.length > 1) {
      problems.push(`${readers.join(" and ")} both read ${name}`);
    }
  }
  return problems;
}

/** Every reason these parts don't add up to one run over the inputs in `names`. */
export function problemsIn(parts, names) {
  const finished = parts.filter((part) => part.report !== null);
  const problems = parts
    .filter((part) => part.report === null)
    .map((part) => `${part.name} has no report.json, so its run didn't finish`);
  if (finished.length === 0) {
    return [...problems, "no part finished"];
  }

  const [first, ...others] = finished;
  const expected = comparisonOf(first.report);
  for (const part of others) {
    const compared = comparisonOf(part.report);
    if (compared !== expected) {
      problems.push(
        `${part.name} compared other builds than ${first.name}: ${compared}, not ${expected}`,
      );
    }
  }
  return [
    ...problems,
    ...problemsOfCoverage(finished, names),
    ...finished.flatMap((part) =>
      part.report.results.flatMap((result) => problemsOfResult(part, result)),
    ),
  ];
}

/** The result with its summaries where `joinParts` puts them. */
function movedTo(out, result) {
  if (result.runs === undefined) {
    return result;
  }
  const runs = Object.entries(result.runs).map(([label, run]) => [
    label,
    { ...run, outFile: fileIn(out, label, run) },
  ]);
  return { ...result, runs: Object.fromEntries(runs) };
}

/**
 * Copies what every part wrote into `out`, and gives back the report of one
 * run over `names`, in that order. Call it when `problemsIn` found nothing.
 */
export function joinParts({ parts, names, out }) {
  const [{ report }] = parts;
  const folders = [...report.builds.map((build) => build.label), "configs"];
  for (const part of parts) {
    for (const folder of folders) {
      const from = path.join(part.folder, folder);
      if (fs.existsSync(from)) {
        fs.cpSync(from, path.join(out, folder), { recursive: true });
      }
    }
  }

  const results = new Map(
    parts.flatMap((part) =>
      part.report.results.map((result) => [result.name, result]),
    ),
  );
  return {
    ...report,
    results: names.map((name) => movedTo(out, results.get(name))),
  };
}
