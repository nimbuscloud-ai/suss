import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
  assembleBaseline,
  isPartial,
  readCounts,
  writeCounts,
} from "./dogfoodBaseline.mjs";

const PACKAGES = {
  "packages/values": {
    name: "@suss/values",
    exports: 53,
    internal: 79,
    consumers: 4,
    unfollowedCalls: 27,
  },
  "packages/adapter/ruby": {
    name: "@suss/adapter-ruby",
    exports: 75,
    internal: 762,
    consumers: 299,
    unfollowedCalls: 107,
  },
  "packages/types-only": {
    name: "@suss/types-only",
    exports: 0,
    internal: 2,
    consumers: 1,
    unfollowedCalls: 0,
  },
};

const SHARED = { pairs: 1649, findingErrors: 0 };

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A repo root with the scripts directory a run writes its counts to. */
function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dogfoodBaseline-"));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, "scripts"));
  return root;
}

test("the totals are the sums of the package counts", () => {
  const { totals } = assembleBaseline({ packages: PACKAGES, shared: SHARED });
  assert.deepEqual(totals, {
    packages: 3,
    packagesWithExports: 2,
    exports: 128,
    internal: 843,
    consumers: 304,
    pairs: 1649,
    unfollowedCalls: 134,
    findingErrors: 0,
  });
});

test("the packages come back in name order, keyed by directory", () => {
  const { packages } = assembleBaseline({ packages: PACKAGES, shared: SHARED });
  assert.deepEqual(Object.keys(packages), [
    "packages/adapter/ruby",
    "packages/types-only",
    "packages/values",
  ]);
});

test("a count the shared counts do not have is left out of the totals", () => {
  const { totals } = assembleBaseline({
    packages: PACKAGES,
    shared: { pairs: 7 },
  });
  assert.equal(totals.pairs, 7);
  assert.equal("findingErrors" in totals, false);
});

test("what a dogfood run writes reads back as the same counts", () => {
  const root = makeRoot();
  writeCounts({ root, packages: PACKAGES, shared: SHARED });
  const read = readCounts(root);
  assert.equal(read.found, true);
  assert.equal(read.file, path.join(root, "scripts/dogfood-counts.json"));
  assert.deepEqual(
    read.value,
    assembleBaseline({ packages: PACKAGES, shared: SHARED }),
  );
});

test("a partial run's counts read back as partial, without totals", () => {
  const root = makeRoot();
  const { "packages/values": values } = PACKAGES;
  writeCounts({
    root,
    packages: { "packages/values": values },
    shared: {},
    requested: ["packages/values"],
  });
  const { value } = readCounts(root);
  assert.deepEqual(value, {
    totals: {},
    packages: { "packages/values": values },
    requested: ["packages/values"],
  });
  assert.equal(isPartial(value), true);
});

test("a partial run that was left with no package is still partial", () => {
  const root = makeRoot();
  writeCounts({ root, packages: {}, shared: {}, requested: [] });
  assert.equal(isPartial(readCounts(root).value), true);
});

test("a complete run after a partial one leaves nothing marked partial", () => {
  const root = makeRoot();
  writeCounts({ root, packages: {}, shared: {}, requested: [] });
  writeCounts({ root, packages: PACKAGES, shared: SHARED });
  assert.equal(isPartial(readCounts(root).value), false);
});

test("a root no dogfood run wrote to has no counts", () => {
  assert.deepEqual(readCounts(makeRoot()), { found: false });
});
