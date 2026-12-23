import assert from "node:assert/strict";
import { test } from "node:test";

import { selectPackages } from "./dogfoodSelection.mjs";

const CHECKER = { name: "@suss/checker", dir: "packages/checker" };
const RUBY = { name: "@suss/adapter-ruby", dir: "packages/adapter/ruby" };
const VALUES = { name: "@suss/values", dir: "packages/values" };
const JOURNEYS = { name: "@suss/acceptance", dir: "tools/acceptance" };

const WORKSPACE = { read: [RUBY, CHECKER, VALUES], others: [JOURNEYS] };

test("asking for nothing selects every package", () => {
  assert.deepEqual(selectPackages([], WORKSPACE), {
    selected: WORKSPACE.read,
    notRead: [],
    unknown: [],
  });
});

test("a package is found by its name or its directory, once, in the usual order", () => {
  const { selected, unknown } = selectPackages(
    [
      "@suss/values",
      "packages/adapter/ruby",
      "./packages/values/",
      "@suss/adapter-ruby",
    ],
    WORKSPACE,
  );
  assert.deepEqual(selected, [RUBY, VALUES]);
  assert.deepEqual(unknown, []);
});

test("a workspace package dogfood never reads is set apart from a name nobody has", () => {
  const { selected, notRead, unknown } = selectPackages(
    ["@suss/acceptance", "@suss/checkers", "@suss/checker"],
    WORKSPACE,
  );
  assert.deepEqual(selected, [CHECKER]);
  assert.deepEqual(notRead, [JOURNEYS]);
  assert.deepEqual(unknown, ["@suss/checkers"]);
});
