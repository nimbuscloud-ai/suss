import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  compareOutputs,
  removeOutput,
  runFailure,
  runSuss,
} from "./summaryRuns.mjs";

/** Runs a made-up CLI that does `body`, with the output path in `out`. */
async function runOf(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "summary-runs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin.js");
  fs.writeFileSync(
    bin,
    `const fs = require("node:fs"); const out = process.argv.at(-1); ${body}`,
  );
  return runSuss({
    build: { bin },
    args: ["extract"],
    cwd: dir,
    outFile: path.join(dir, "out", "app.json"),
    nodeFlags: [],
  });
}

const note = (part) =>
  `fs.writeFileSync(out, "[]"); fs.writeFileSync(out.replace(".json", ".incomplete.json"), ${JSON.stringify(JSON.stringify({ unread: [part] }))});`;

test("a run says what it took and what the cache gave", async (t) => {
  const run = await runOf(
    t,
    `fs.writeFileSync(out, "[{}, {}]"); console.error("  cache: hit (all)");`,
  );

  assert.equal(runFailure(run), null);
  assert.equal(run.summaries, 2);
  assert.equal(run.cache, "hit (all)");
  assert.ok(run.peakBytes > 0);
  assert.deepEqual(fs.readdirSync(path.dirname(run.outFile)), ["app.json"]);
});

test("a run that exits non-zero or writes nothing failed", async (t) => {
  const thrown = await runOf(
    t,
    `console.error("no tsconfig"); process.exit(1)`,
  );
  const silent = await runOf(t, "");

  assert.equal(runFailure(thrown), "exit 1: no tsconfig");
  assert.equal(runFailure(silent), "wrote no output");
});

test("a run that skipped a file failed, and other notes are fine", async (t) => {
  const skipped = await runOf(
    t,
    note({ kind: "fileSkipped", files: ["src/a.ts"], message: "too deep" }),
  );
  const other = await runOf(t, note({ kind: "packageUnread" }));

  assert.equal(runFailure(skipped), "skipped src/a.ts: too deep");
  assert.equal(runFailure(other), null);
  removeOutput(skipped.outFile);
  assert.deepEqual(fs.readdirSync(path.dirname(skipped.outFile)), []);
});

test("two outputs are compared up to the first byte that differs", async (t) => {
  const left = await runOf(t, `fs.writeFileSync(out, "[1,\\n2]")`);
  const same = await runOf(t, `fs.writeFileSync(out, "[1,\\n2]")`);
  const right = await runOf(t, `fs.writeFileSync(out, "[1,\\n3]")`);

  assert.equal(compareOutputs(left.outFile, same.outFile), null);
  assert.deepEqual(compareOutputs(left.outFile, right.outFile), {
    offset: 4,
    line: 2,
    context: ["[1, 2]", "[1, 3]"],
  });
});
