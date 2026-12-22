import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  findSecondReaders,
  readExemptions,
  readerLayout,
} from "./checkReaders.mjs";
import { ROOT } from "./workspacePackages.mjs";

const fixtures = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "__fixtures__",
  "checkReaders",
);

const SCOPES = ["packages/framework", "packages/adapter/python/src"];
const TREE_SITTER_SCOPES = ["packages/adapter/python/src"];

function offensesFor(fixture, exempt = new Map()) {
  return findSecondReaders({
    root: path.join(fixtures, fixture),
    scopes: SCOPES,
    facility: [],
    exempt,
    treeSitterScopes: TREE_SITTER_SCOPES,
  });
}

test("says nothing about code that asks the facility", () => {
  assert.deepEqual(offensesFor("passing"), []);
});

test("reports the file, the line and the probe that fired", () => {
  const offenses = offensesFor("offending");
  assert.equal(offenses.length, 2);
  assert.ok(
    offenses.some((offense) =>
      offense.startsWith(
        "packages/framework/example/src/index.ts:5: takes a literal off the syntax",
      ),
    ),
    offenses.join("\n"),
  );
  assert.ok(
    offenses.some((offense) =>
      offense.startsWith(
        "packages/adapter/python/src/routes.ts:3: strips a string node's quotes",
      ),
    ),
    offenses.join("\n"),
  );
});

test("a probe fires only against the syntax it is about", () => {
  const onlyPython = findSecondReaders({
    root: path.join(fixtures, "offending"),
    scopes: ["packages/adapter/python/src"],
    facility: [],
    exempt: new Map(),
    treeSitterScopes: TREE_SITTER_SCOPES,
  });
  assert.equal(onlyPython.length, 1);
  assert.match(onlyPython[0], /routes\.ts:3/);
});

test("an exempt file passes", () => {
  const exempt = new Map([
    ["packages/framework/example/src/index.ts", "routePathOf"],
    ["packages/adapter/python/src/routes.ts", "routePathOf"],
  ]);
  assert.deepEqual(offensesFor("offending", exempt), []);
});

test("an exempt entry that no longer reads syntax has to come out", () => {
  const exempt = new Map([
    ["packages/framework/example/src/index.ts", "routePathOf"],
  ]);
  const offenses = offensesFor("passing", exempt);
  assert.deepEqual(offenses, [
    "packages/framework/example/src/index.ts: exempt file reads no syntax any more; drop its entry from the package's readerExempt.json",
  ]);
});

test("an exempt entry for a file that is gone has to come out", () => {
  const exempt = new Map([["packages/framework/gone/src/index.ts", "gone"]]);
  const offenses = offensesFor("passing", exempt);
  assert.deepEqual(offenses, [
    "packages/framework/gone/src/index.ts: exempt file is gone; drop its entry from the package's readerExempt.json",
  ]);
});

test("a package's readerExempt.json exempts its own files", () => {
  const root = path.join(fixtures, "exempted");
  assert.deepEqual(
    [...readExemptions(root)],
    [
      ["packages/adapter/python/src/routes.ts", "routePathOf"],
      ["packages/framework/example/src/index.ts", "routePathOf"],
    ],
  );
  assert.deepEqual(
    findSecondReaders({
      root,
      scopes: SCOPES,
      facility: [],
      treeSitterScopes: TREE_SITTER_SCOPES,
    }),
    [],
  );
});

test("every adapter folder is scanned and has a facility", () => {
  const { scopes, facility, problems } = readerLayout(ROOT);
  assert.deepEqual(problems, []);
  const adapterDir = path.join(ROOT, "packages/adapter");
  const names = fs
    .readdirSync(adapterDir)
    .filter((name) =>
      fs.existsSync(path.join(adapterDir, name, "package.json")),
    );
  assert.ok(names.length > 0);
  for (const name of names) {
    const src = `packages/adapter/${name}/src`;
    assert.ok(scopes.includes(src), `${name} is not scanned`);
    assert.ok(
      facility.some((entry) => entry.startsWith(`${src}/`)),
      `${name} has no facility`,
    );
  }
});

test("an adapter left out of the facility list is an error", () => {
  const { problems } = readerLayout(ROOT, { cobol: ["values"] });
  assert.ok(
    problems.some((problem) =>
      problem.startsWith("packages/adapter/go/src: adapter has no facility"),
    ),
    problems.join("\n"),
  );
  assert.ok(
    problems.some((problem) => problem.startsWith("cobol: facility listed")),
    problems.join("\n"),
  );
});

test("a facility that does not exist is an error", () => {
  const offenses = findSecondReaders({
    root: ROOT,
    scopes: [],
    facility: ["packages/adapter/go/src/nothing"],
    exempt: new Map(),
    treeSitterScopes: [],
  });
  assert.deepEqual(offenses, [
    "packages/adapter/go/src/nothing: facility is missing; update this script",
  ]);
});

test("an exempt entry without a reason is refused", () => {
  assert.throws(
    () => readExemptions(path.join(fixtures, "noReason")),
    /packages\/framework\/example\/readerExempt\.json: the entry for src\/index\.ts needs a reason/,
  );
});
