import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { settle } from "./machineLoad.mjs";

test("settle waits until the load has fallen", async (t) => {
  const cores = os.cpus().length;
  const loads = [2, 2, 2, 0.1];
  const loadavg = t.mock.method(os, "loadavg", () => [
    (loads.length > 1 ? loads.shift() : loads[0]) * cores,
  ]);
  t.mock.method(process.stderr, "write", () => true);

  const load = await settle({ maxLoadPerCore: 0.4, limitMs: 5000, pollMs: 1 });

  assert.ok(Math.abs(load - 0.1) < 1e-9);
  assert.ok(loadavg.mock.callCount() >= 4);
});

// A call that drops the promise measures on a busy machine and says nothing.
test("every script that waits for the load awaits or returns the wait", () => {
  const dir = import.meta.dirname;
  const calls = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    .flatMap((name) =>
      fs
        .readFileSync(path.join(dir, name), "utf8")
        .split("\n")
        .filter((line) => /\bsettle(BetweenRuns)?\(/.test(line))
        .filter((line) => !/\bfunction settle/.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );
  const dropped = calls.filter((call) => !/\b(await|return) settle/.test(call));

  assert.ok(calls.length > 0);
  assert.deepEqual(dropped, []);
});
