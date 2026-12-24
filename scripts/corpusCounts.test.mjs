import assert from "node:assert/strict";
import { test } from "node:test";

import { changesFrom } from "./corpusCounts.mjs";

const RECORDED = { pin: "0288021c9c0f", summaries: 100, boundaries: 90 };

const cases = {
  "the counts are the recorded ones": [{}, []],
  "both counts rose": [{ summaries: 172, boundaries: 162 }, ["rose", "rose"]],
  "one count dropped": [{ boundaries: 89 }, ["dropped"]],
  "one rose and the other dropped": [
    { summaries: 101, boundaries: 89 },
    ["rose", "dropped"],
  ],
  "the target is pinned somewhere else": [
    { pin: "ffffffffffff", summaries: 1 },
    ["repinned"],
  ],
};

for (const [when, [changes, expected]] of Object.entries(cases)) {
  test(`says what changed when ${when}`, () => {
    const found = changesFrom("server", RECORDED, { ...RECORDED, ...changes });
    assert.deepEqual(
      found.map(({ change }) => change),
      expected,
    );
  });
}

test("says which count changed, and by how much", () => {
  const [found] = changesFrom("server", RECORDED, {
    ...RECORDED,
    summaries: 96,
  });
  assert.match(found.message, /^server: summaries dropped from 100 to 96 /);
});
