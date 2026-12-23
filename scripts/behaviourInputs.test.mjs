import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { behaviourInputs } from "./behaviourInputs.mjs";

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "behaviourInputs-"));

after(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
});

function git(...args) {
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdio: "pipe" },
  );
}

/** Whether a commit that changes only `file` gets another hash than its parent. */
function changesTheHash(file) {
  for (const text of ["before\n", "after\n"]) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
    git("add", "-A");
    git("commit", "--quiet", "--message", "change");
  }
  return behaviourInputs("HEAD~1", cwd) !== behaviourInputs("HEAD", cwd);
}

git("init", "--quiet");

for (const file of [
  "packages/a/src/index.ts",
  "packages/a/src/index.test.ts",
  "packages/a/src/agentInstructions.md",
  "fixtures/orders/README.txt",
  "tools/acceptance/src/journeys.test.ts",
  "scripts/dogfood.mjs",
  "intent/a.prd.yaml",
  "tsconfig.base.json",
  "package-lock.json",
  "turbo.json",
  ".nvmrc",
  ".github/workflows/ci.yml",
  ".github/actions/prepare/action.yml",
]) {
  test(`a commit that changes ${file} runs the behaviour job`, () => {
    assert.equal(changesTheHash(file), true);
  });
}

for (const file of [
  "README.md",
  "docs/index.md",
  "design/notes.md",
  "packages/a/README.md",
  "packages/a/coverage/coverage-summary.json",
  ".github/workflows/release.yml",
  ".github/badges/coverage-a.svg",
]) {
  test(`a commit that changes only ${file} skips it when its parent passed`, () => {
    assert.equal(changesTheHash(file), false);
  });
}
