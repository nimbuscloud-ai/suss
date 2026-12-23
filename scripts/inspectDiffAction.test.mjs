/**
 * inspectDiffAction.test.mjs: runs the first half of the inspect-diff action,
 * up to where it has both summary files, the way a runner would.
 *
 * The action's own scripts run in bash with a `suss` that writes down how it
 * was called. actions/cache is replaced by a map from the key and the path
 * together, because GitHub finds an entry only when both are the same.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import { ROOT } from "./workspacePackages.mjs";

const ACTION = path.join(ROOT, ".github/actions/inspect-diff/action.yml");
const { inputs: declared, runs } = parse(fs.readFileSync(ACTION, "utf8"));
const defaults = Object.fromEntries(
  Object.entries(declared).map(([name, one]) => [name, one.default]),
);

// The install needs the network, and the checkout of the base needs a remote.
const LEFT_OUT = ["Install suss", "Check out the base"];
const LAST = "Keep the summaries of the base";

const FAKE_SUSS = `#!/bin/bash
echo "$*" >> "$RUNNER_TEMP/calls.txt"
printf 'summaries of %s' "$COMMIT" > "\${@: -1}"
`;

function lookUp(name, context) {
  return name.split(".").reduce((at, key) => at?.[key], context) ?? "";
}

/** Conditions here are comparisons with a string, joined by &&. */
function holds(condition, context) {
  if (condition === undefined) {
    return true;
  }

  return condition.split(" && ").every((one) => {
    const [, name, operator, text] = one.match(/^(\S+) (==|!=) '(.*)'$/);
    return (lookUp(name, context) === text) === (operator === "==");
  });
}

function fill(text, context) {
  return String(text).replace(/\$\{\{ (\S+) \}\}/g, (_, name) =>
    lookUp(name, context),
  );
}

function fillAll(values, context) {
  return Object.fromEntries(
    Object.entries(values).map(([name, text]) => [name, fill(text, context)]),
  );
}

/** What `actions/cache` reports back for a save or a restore. */
function useCache(cache, step, context) {
  const { path: file, key } = fillAll(step.with, context);
  const entry = `${key} at ${file}`;
  if (step.uses.startsWith("actions/cache/save@")) {
    if (fs.existsSync(file)) {
      cache.set(entry, fs.readFileSync(file));
    }
    return {};
  }

  if (!cache.has(entry)) {
    return {};
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, cache.get(entry));
  return { "cache-hit": "true" };
}

/** The outputs of a step that is a bash script. */
function runScript(step, context, { temp, bin }) {
  const output = path.join(temp, "output");
  fs.writeFileSync(output, "");
  execFileSync("bash", ["-eo", "pipefail", "-c", step.run], {
    cwd: temp,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      RUNNER_OS: "Linux",
      GITHUB_OUTPUT: output,
      SUSS_BASE: path.join(temp, "base"),
      COMMIT: step.name === "Read the base" ? "the base" : context.github.sha,
      ...fillAll(step.env ?? {}, context),
    },
  });
  const lines = fs.readFileSync(output, "utf8").split("\n").filter(Boolean);
  return Object.fromEntries(lines.map((line) => line.split(/=(.*)/s)));
}

/** A repository with an empty cache. Each call is one run of the action. */
function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "inspect-diff-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  const temp = path.join(root, "temp");
  const cache = new Map();
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "suss"), FAKE_SUSS, { mode: 0o755 });

  return (github, inputs = {}) => {
    fs.rmSync(temp, { recursive: true, force: true });
    fs.mkdirSync(path.join(temp, "base"), { recursive: true });
    const context = {
      inputs: { ...defaults, ...inputs },
      github,
      runner: { temp },
      steps: { install: { outputs: { version: "1.0.0" } } },
    };

    const end = runs.steps.findIndex((step) => step.name === LAST) + 1;
    const ran = [];
    for (const step of runs.steps.slice(0, end)) {
      if (LEFT_OUT.includes(step.name) || !holds(step.if, context)) {
        continue;
      }

      const outputs =
        step.run === undefined
          ? useCache(cache, step, context)
          : runScript(step, context, { temp, bin });
      ran.push(step.name);
      context.steps[step.id] = { outputs };
    }

    const before = path.join(temp, "suss/before.json");
    const calls = fs.readFileSync(path.join(temp, "calls.txt"), "utf8");
    return {
      ran,
      before: fs.existsSync(before) ? fs.readFileSync(before, "utf8") : null,
      calls: calls.trim().split("\n"),
    };
  };
}

const push = (sha) => ({ event_name: "push", sha });
const pullRequest = (sha, base) => ({
  event_name: "pull_request",
  sha,
  event: { pull_request: { base: { sha: base } } },
});

test("a pull request compares with the summaries the push of its base saved", (t) => {
  const run = repository(t);
  run(push("aaa"));

  const { ran, before } = run(pullRequest("bbb", "aaa"));

  assert.equal(before, "summaries of aaa");
  assert.ok(!ran.includes("Read the base"));
});

test("a later push to a pull request finds the base that an earlier one read", (t) => {
  const run = repository(t);

  const first = run(pullRequest("bbb", "aaa"));
  const second = run(pullRequest("ccc", "aaa"));

  assert.ok(first.ran.includes("Read the base"));
  assert.ok(!second.ran.includes("Read the base"));
  assert.equal(second.before, "summaries of the base");
});

test("a pull request reads its base when the packs changed or the cache is off", (t) => {
  const run = repository(t);
  run(push("aaa"));

  for (const inputs of [{ extract: "-f hono" }, { cache: "false" }]) {
    const { ran } = run(pullRequest("bbb", "aaa"), inputs);
    assert.ok(ran.includes("Read the base"));
  }
});

test("both reads ask for timings only when -f says it is one read", (t) => {
  const run = repository(t);
  const timed = (extract) =>
    run(pullRequest("bbb", "aaa"), { extract, cache: "false" }).calls.map(
      (call) => call.includes(" --timing "),
    );

  assert.deepEqual(timed("-p tsconfig.json -f hono"), [true, true]);
  // suss.json can list several reads here, and suss refuses --timing for them.
  assert.deepEqual(timed(""), [false, false]);
  assert.deepEqual(timed("--dir services"), [false, false]);
});
