import assert from "node:assert/strict";
import { test } from "node:test";

import { differingUnits } from "./summaryDifference.mjs";

const unit = (id, rest = {}) => ({ identity: { id }, ...rest });

test("two lists with the same units and fields don't differ, whatever their order", () => {
  const a = unit("a", { transitions: [{ status: 200 }] });
  const b = unit("b", { gaps: [] });
  assert.deepEqual(differingUnits([a, b], [b, structuredClone(a)]), []);
});

test("a changed value is reported at the field it is in, with both values", () => {
  const left = unit("a", { transitions: [{ status: 200 }, { status: 404 }] });
  const right = unit("a", { transitions: [{ status: 200 }, { status: 410 }] });
  assert.deepEqual(differingUnits([left], [right]), [
    {
      unit: "a",
      fields: [{ field: "transitions[1].status", left: "404", right: "410" }],
    },
  ]);
});

test("an entry added to a list is one field, not one per entry after it", () => {
  const left = unit("a", { transitions: [{ status: 200 }] });
  const right = unit("a", { transitions: [{ status: 401 }, { status: 200 }] });
  assert.deepEqual(differingUnits([left], [right]), [
    {
      unit: "a",
      fields: [{ field: "transitions", left: "1 entry", right: "2 entries" }],
    },
  ]);
});

test("a field on one side only says the other has nothing", () => {
  const left = unit("a", { metadata: { deps: null } });
  const right = unit("a", { metadata: { deps: null, wrappers: ["guard"] } });
  assert.deepEqual(differingUnits([left], [right]), [
    {
      unit: "a",
      fields: [
        { field: "metadata.wrappers", left: "nothing", right: '["guard"]' },
      ],
    },
  ]);
});

test("a unit in one list only says which list", () => {
  assert.deepEqual(
    differingUnits([unit("a"), unit("b")], [unit("b"), unit("c")]),
    [
      { unit: "a", onlyIn: "left" },
      { unit: "c", onlyIn: "right" },
    ],
  );
});
