import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { reportOn } from "./checkScheduledRuns.mjs";

const FUZZ = { name: "Fuzz", workflow: "fuzz.yml", maxAgeDays: 3 };
const NOW = Date.parse("2026-12-24T18:00:00Z");
const RELEASE = { commit: "released", now: NOW };

/** A green run on main of another commit, `hoursAgo` before the release. */
function ran(hoursAgo, changes = {}) {
  return {
    databaseId: 7,
    status: "completed",
    conclusion: "success",
    createdAt: new Date(NOW - hoursAgo * 60 * 60 * 1000).toISOString(),
    headBranch: "main",
    headSha: "earlier",
    url: `run-${hoursAgo}h`,
    ...changes,
  };
}

const RED = { conclusion: "failure" };
const ON_COMMIT = { headSha: "released" };
const RUNNING = { status: "in_progress", conclusion: "" };

/** The runs GitHub lists, and the run that stops the release, or null when it may go on. */
const cases = {
  "the last run on main is green": [[ran(3), ran(27, RED)], null],
  "the last run on main is red": [[ran(3, RED), ran(27)], "run-3h"],
  "a run timed out": [[ran(3, { conclusion: "timed_out" })], "run-3h"],
  "GitHub lists the older run first": [[ran(27), ran(3, RED)], "run-3h"],
  "main is red, and a later run on this commit is green": [
    [ran(1, ON_COMMIT), ran(3, RED)],
    null,
  ],
  "main has a green run after a red one on this commit": [
    [ran(1), ran(3, { ...ON_COMMIT, ...RED })],
    "run-3h",
  ],
  "this commit was red and then green": [
    [ran(1, ON_COMMIT), ran(3, { ...ON_COMMIT, ...RED })],
    null,
  ],
  "a run on this commit isn't finished": [
    [ran(0, { ...ON_COMMIT, ...RUNNING }), ran(3)],
    "run-0h",
  ],
  "a run on another commit isn't finished": [[ran(0, RUNNING), ran(3)], null],
  "a cancelled run comes after a red one": [
    [ran(1, { conclusion: "cancelled" }), ran(3, RED)],
    "run-3h",
  ],
  "the run on this commit was cancelled": [
    [ran(1, { ...ON_COMMIT, conclusion: "cancelled" }), ran(3)],
    null,
  ],
  "a red run was on another branch": [
    [ran(1, { ...RED, headBranch: "topic" }), ran(3)],
    null,
  ],
  "the run on this commit was started on another branch": [
    [ran(1, { ...ON_COMMIT, headBranch: "release" }), ran(3, RED)],
    null,
  ],
  "one night was missed": [[ran(50)], null],
  "the last run is four days old": [[ran(100)], "run-100h"],
  "an old run is on this commit": [[ran(100, ON_COMMIT)], null],
};

for (const [when, [runs, link]] of Object.entries(cases)) {
  test(`${link === null ? "lets a release go on" : "stops a release"} when ${when}`, () => {
    const report = reportOn(FUZZ, runs, RELEASE);
    assert.deepEqual(
      report.map(({ stops, text }) => [stops, text.split(": ").at(-1)]),
      link === null ? [] : [[true, link]],
    );
  });
}

test("stops a release when GitHub lists nothing that finished", () => {
  for (const runs of [[], [ran(1, { conclusion: "cancelled" })]]) {
    const [{ stops, text }] = reportOn(FUZZ, runs, RELEASE);
    assert.ok(stops);
    assert.match(text, /doesn't list a finished/);
  }
});

test("an old Corpus run stops a release, also when counts only rose", () => {
  const corpus = {
    ...FUZZ,
    changesIn: () => [{ change: "rose", message: "server rose" }],
  };
  assert.deepEqual(
    reportOn(corpus, [ran(100, RED)], RELEASE).map(({ stops }) => stops),
    [false, false, true],
  );
});

const bin = fs.mkdtempSync(path.join(os.tmpdir(), "scheduled-runs-"));
after(() => fs.rmSync(bin, { recursive: true, force: true }));

/**
 * A gh that lists the same runs for every workflow, and downloads a
 * counts file with these changes. It fails when it's asked for the one
 * that is null.
 */
function fakeGh({ runs, changes }) {
  const [list, counts] = [runs, changes && { changes }].map(JSON.stringify);
  return `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const dir = args[args.indexOf("--dir") + 1];
const said = args[1] === "download" ? ${counts ?? null} : ${list};
if (said === null) {
  process.stderr.write("HTTP 403");
  process.exit(1);
}
if (args[1] === "download") {
  fs.writeFileSync(dir + "/corpus-counts.json", JSON.stringify(said));
} else {
  process.stdout.write(JSON.stringify(said));
}
`;
}

function check(answers, env = {}) {
  fs.writeFileSync(path.join(bin, "gh"), fakeGh(answers), { mode: 0o755 });
  return spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "checkScheduledRuns.mjs")],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_ACTIONS: "true",
        RELEASE_ANYWAY: "",
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        ...env,
      },
    },
  );
}

const now = { createdAt: new Date().toISOString() };
const green = [ran(0, now)];
const red = [ran(0, { ...now, ...RED })];
const ROSE = { change: "rose", message: "server: summaries rose" };
const DROPPED = { change: "dropped", message: "api: summaries dropped" };

test("exits 0 when both workflows are green", () => {
  const { status, stdout } = check({ runs: green, changes: null });
  assert.equal(status, 0, stdout);
  assert.doesNotMatch(stdout, /::/);
});

/** What the red Corpus run uploaded, and the level its line and each change is printed at. */
const corpusRuns = {
  "counts that rose are printed": [[ROSE], "notice", ["notice"]],
  "a count that dropped is an error": [
    [ROSE, DROPPED],
    "error",
    ["notice", "error"],
  ],
  "a target pinned somewhere else is an error": [
    [{ change: "repinned", message: "api: pins" }],
    "error",
    ["error"],
  ],
  "a red run where nothing changed is an error": [[], "error", []],
};

for (const [what, [changes, level, levels]] of Object.entries(corpusRuns)) {
  test(`in a red Corpus run, ${what}`, () => {
    const { stdout } = check({ runs: red, changes });
    assert.ok(stdout.includes(`::${level}::The last Corpus run`), stdout);
    changes.forEach(({ message }, i) => {
      assert.ok(stdout.includes(`::${levels[i]}::${message}`), stdout);
    });
  });
}

test("a red Corpus run without the file is an error, with the reason", () => {
  const { stdout } = check({ runs: red, changes: null });
  assert.match(stdout, /::error::The last Corpus run/);
  assert.match(stdout, /::error::Couldn't read which counts.*HTTP 403/);
});

test("exits 1 when the Fuzz run is red, whatever the counts did", () => {
  const { status, stdout } = check({ runs: red, changes: [ROSE] });
  assert.equal(status, 1);
  assert.match(stdout, /::error::The last Fuzz run .*: run-0h/);
});

test("exits 1 when GitHub doesn't answer", () => {
  const { status, stdout } = check({ runs: null, changes: null });
  assert.equal(status, 1);
  assert.match(stdout, /::error::Couldn't ask GitHub.*HTTP 403/);
});

test("goes on with a reason, and keeps the red runs in the log", () => {
  const answers = { runs: red, changes: [DROPPED] };
  const { status, stdout } = check(answers, { RELEASE_ANYWAY: "an old bug" });
  assert.equal(status, 0);
  assert.match(stdout, /::warning::The last Fuzz run/);
  assert.match(stdout, /::warning::api: summaries dropped/);
  assert.match(stdout, /::warning::Releasing anyway: an old bug/);
  assert.equal(check(answers, { RELEASE_ANYWAY: "  " }).status, 1);
});
