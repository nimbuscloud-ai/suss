import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FIXTURE_INPUTS } from "./byteCheckInputs.mjs";
import { joinParts, problemsIn, readParts } from "./joinReports.mjs";

const BYTE_CHECK = path.join(import.meta.dirname, "byteCheck.mjs");

const BUILDS = {
  builds: [
    { label: "main", dir: "/builds/one", sha: "1111111", dirty: false },
    { label: "branch", dir: "/builds/two", sha: "2222222", dirty: false },
  ],
  dist: ["aaa", "bbb"],
  nodeFlags: ["--max-old-space-size=12288"],
};

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "join-reports-"));
}

/** A folder as a finished run leaves it, on a machine whose paths don't exist here. */
function writePart(dir, name, inputs, changes = {}) {
  const folder = path.join(dir, name);
  const results = Object.entries(inputs).map(([input, [left, right]]) => {
    const file = `${input.replaceAll("/", "_")}.json`;
    const runs = Object.fromEntries(
      Object.entries({ main: left, branch: right }).map(([label, text]) => {
        fs.mkdirSync(path.join(folder, label), { recursive: true });
        fs.writeFileSync(path.join(folder, label, file), text);
        const outFile = `/elsewhere/${name}/${label}/${file}`;
        return [label, { outFile, wallMs: 1000, peakBytes: 1, summaries: 1 }];
      }),
    );
    return left === right
      ? { name: input, group: "fixtures", status: "identical", runs }
      : {
          name: input,
          group: "fixtures",
          status: "differs",
          diff: { offset: 1, line: 1, context: [left, right] },
          runs,
        };
  });
  fs.mkdirSync(path.join(folder, "configs", name), { recursive: true });
  fs.writeFileSync(path.join(folder, "configs", name, "pack.json"), "{}");
  writeReport(folder, { ...BUILDS, results, ...changes });
  return folder;
}

function writeReport(folder, report) {
  fs.writeFileSync(path.join(folder, "report.json"), JSON.stringify(report));
}

/** Two parts that together read `a`, `b` and `c`. Only `c` differs. */
function twoParts(changes) {
  const dir = tempDir();
  writePart(dir, "part-1", { c: ["[1]", "[2]"], a: ["[]", "[]"] });
  writePart(dir, "part-2", { b: ["[]", "[]"] }, changes);
  return dir;
}

test("two parts become the report of one run, in the order of the inputs", () => {
  const out = tempDir();
  const parts = readParts(twoParts());
  const names = ["a", "b", "c"];

  assert.deepEqual(problemsIn(parts, names), []);
  const report = joinParts({ parts, names, out });
  assert.deepEqual(
    report.results.map((result) => [result.name, result.status]),
    [
      ["a", "identical"],
      ["b", "identical"],
      ["c", "differs"],
    ],
  );
  assert.deepEqual(report.builds, BUILDS.builds);
  assert.deepEqual(report.dist, BUILDS.dist);
  assert.deepEqual(fs.readdirSync(path.join(out, "configs")).sort(), [
    "part-1",
    "part-2",
  ]);
  const { main, branch } = report.results[2].runs;
  assert.equal(main.outFile, path.join(out, "main", "c.json"));
  assert.equal(fs.readFileSync(main.outFile, "utf8"), "[1]");
  assert.equal(fs.readFileSync(branch.outFile, "utf8"), "[2]");
});

test("an input no part read is a problem", () => {
  const problems = problemsIn(readParts(twoParts()), ["a", "b", "c", "d"]);
  assert.deepEqual(problems, ["no part read d"]);
});

test("a part whose run didn't finish is a problem, and so are its inputs", () => {
  const dir = twoParts();
  fs.rmSync(path.join(dir, "part-2", "report.json"));
  assert.deepEqual(problemsIn(readParts(dir), ["a", "b", "c"]), [
    "part-2 has no report.json, so its run didn't finish",
    "no part read b",
  ]);
});

test("a folder without any finished part is a problem", () => {
  assert.deepEqual(problemsIn(readParts(tempDir()), ["a"]), [
    "no part finished",
  ]);
});

test("an input that two parts read, or that wasn't asked for, is a problem", () => {
  const dir = twoParts();
  writePart(dir, "part-3", { a: ["[]", "[]"], z: ["[]", "[]"] });
  assert.deepEqual(problemsIn(readParts(dir), ["a", "b", "c"]), [
    "part-3 read z, which wasn't asked for",
    "part-1 and part-3 both read a",
  ]);
});

for (const [what, changes] of Object.entries({
  commit: {
    builds: [BUILDS.builds[0], { ...BUILDS.builds[1], sha: "3333333" }],
  },
  "built code": { dist: ["aaa", "ccc"] },
  "uncommitted changes": {
    builds: [BUILDS.builds[0], { ...BUILDS.builds[1], dirty: true }],
  },
  "heap limit": { nodeFlags: ["--max-old-space-size=8192"] },
})) {
  test(`parts that differ in their ${what} don't join`, () => {
    const problems = problemsIn(readParts(twoParts(changes)), ["a", "b", "c"]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^part-2 compared other builds than part-1: /);
  });
}

test("parts join when only the folders of their builds differ", () => {
  const builds = BUILDS.builds.map((build) => ({ ...build, dir: "/other" }));
  const parts = readParts(twoParts({ builds }));
  assert.deepEqual(problemsIn(parts, ["a", "b", "c"]), []);
});

test("an app whose clone wasn't there is a problem", () => {
  const dir = twoParts({
    results: [{ name: "b", status: "skipped", reason: "no clone at /b" }],
  });
  assert.deepEqual(problemsIn(readParts(dir), ["a", "b", "c"]), [
    "part-2 didn't read b: no clone at /b",
  ]);
});

test("only an input that differs needs its summaries", () => {
  const dir = twoParts();
  const names = ["a", "b", "c"];
  fs.rmSync(path.join(dir, "part-1", "main", "a.json"));
  assert.deepEqual(problemsIn(readParts(dir), names), []);

  fs.rmSync(path.join(dir, "part-1", "branch", "c.json"));
  assert.deepEqual(problemsIn(readParts(dir), names), [
    "part-1 has no summaries of branch for c",
  ]);
});

/** Runs the byte check over three of its own inputs. */
function byteCheck(args) {
  return spawnSync(process.execPath, [BYTE_CHECK, ...args], {
    encoding: "utf8",
  });
}

const [ONE, TWO, THREE] = FIXTURE_INPUTS.map((input) => input.name);

test("--join writes the joined folder, and exits as the complete run would", () => {
  const dir = tempDir();
  const out = path.join(tempDir(), "joined");
  writePart(dir, "part-1", { [THREE]: ["[1]", "[2]"] });
  writePart(dir, "part-2", { [ONE]: ["[]", "[]"], [TWO]: ["[]", "[]"] });

  const names = [ONE, TWO, THREE].join(",");
  const run = byteCheck(["--join", dir, "--names", names, "--out", out]);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /3 inputs: 2 identical, 1 differs\./);
  const report = JSON.parse(
    fs.readFileSync(path.join(out, "report.json"), "utf8"),
  );
  assert.deepEqual(
    report.results.map((result) => result.name),
    [ONE, TWO, THREE],
  );
});

test("--join leaves an earlier result alone when a part is missing", () => {
  const dir = tempDir();
  const out = tempDir();
  writePart(dir, "part-1", { [ONE]: ["[]", "[]"] });
  writeReport(out, { earlier: true });

  const names = [ONE, TWO].join(",");
  const run = byteCheck(["--join", dir, "--names", names, "--out", out]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, new RegExp(`no part read ${TWO}`));
  assert.deepEqual(fs.readdirSync(out), ["report.json"]);
  assert.match(
    fs.readFileSync(path.join(out, "report.json"), "utf8"),
    /earlier/,
  );
});

test("--names chooses an input whose name is part of another one", () => {
  const inside = FIXTURE_INPUTS.find((input) =>
    FIXTURE_INPUTS.some(
      (other) => other !== input && other.name.includes(input.name),
    ),
  );
  const run = byteCheck(["--list", "--names", inside.name]);
  const listed = run.stdout.split("\n").filter((line) => /^\S/.test(line));
  assert.deepEqual(listed, [inside.name]);
});

test("--names stops at a name that isn't in the list", () => {
  const run = byteCheck(["--list", "--names", `${ONE},no such input`]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /No input is called no such input\./);
});
