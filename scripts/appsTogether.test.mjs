import assert from "node:assert/strict";
import { test } from "node:test";

import { nextToRun, roomOn, runTogether } from "./appsTogether.mjs";

const GB = 1024 ** 3;
const ROOM = { limit: 4, memoryBytes: 16 * GB };

/** A made-up app in a clone of its own, needing this many gigabytes. */
function app(name, gigabytes, more = {}) {
  const peakBytes = gigabytes === null ? null : gigabytes * GB;
  return { name, folder: name, alone: true, peakBytes, ...more };
}

function nextName(waiting, running, room = ROOM) {
  return nextToRun(waiting, running, room)?.name ?? null;
}

test("the default is a third of the cores and half the memory", () => {
  assert.deepEqual(roomOn({ cores: 12, memoryBytes: 32 * GB }), ROOM);
  assert.equal(roomOn({ cores: 2, memoryBytes: 8 * GB }).limit, 1);
});

test("the app that needs the most memory starts first", () => {
  assert.equal(nextName([app("a", 1), app("b", 4), app("c", 2)], []), "b");
});

test("with a limit of one the apps run in their order", () => {
  const room = { ...ROOM, limit: 1 };
  const waiting = [app("a", 1), app("b", 4)];

  assert.equal(nextName(waiting, [], room), "a");
  assert.equal(nextName(waiting, [app("c", 1)], room), null);
});

test("nothing starts once the limit is reached", () => {
  const running = ["a", "b", "c", "d"].map((name) => app(name, 1));

  assert.equal(nextName([app("e", 1)], running), null);
  assert.equal(nextName([app("e", 1)], running.slice(1)), "e");
});

test("an app waits until its memory fits, and a smaller one goes ahead", () => {
  const running = [app("a", 9), app("b", 4)];

  assert.equal(nextName([app("c", 4)], running), null);
  assert.equal(nextName([app("c", 4), app("d", 2)], running), "d");
});

test("two large apps never run together, even when both would fit", () => {
  assert.equal(nextName([app("b", 6)], [app("a", 6)]), null);
  assert.equal(nextName([app("b", 4)], [app("a", 6)]), "b");
});

test("an app nobody has measured counts as large", () => {
  assert.equal(nextName([app("b", null)], [app("a", 6)]), null);
  assert.equal(nextName([app("b", null)], [app("a", null)]), null);
  assert.equal(nextName([app("b", null)], [app("a", 1)]), "b");
});

test("an app larger than the room still runs by itself", () => {
  assert.equal(nextName([app("a", 20)], []), "a");
  assert.equal(nextName([app("a", 20)], [app("b", 1)]), null);
});

test("two inputs of one clone never run together", () => {
  const running = [app("a", 1, { folder: "twenty" })];

  assert.equal(nextName([app("b", 1, { folder: "twenty" })], running), null);
  assert.equal(nextName([app("b", 1)], running), "b");
});

test("inputs that only read a folder share it, and one that changes it doesn't", () => {
  const reads = { folder: "checkout", alone: false };
  const hides = { folder: "checkout", alone: true };

  assert.equal(nextName([app("b", 1, reads)], [app("a", 1, reads)]), "b");
  assert.equal(nextName([app("b", 1, hides)], [app("a", 1, reads)]), null);
  assert.equal(nextName([app("b", 1, reads)], [app("a", 1, hides)]), null);
});

/** Runs apps that each take some turns of the event loop, and records what overlapped. */
async function trace(apps, room) {
  const running = new Set();
  const overlaps = [];
  const reported = [];
  const company = {};
  await runTogether(
    apps,
    room,
    async (one, hadCompany) => {
      running.add(one);
      overlaps.push([...running].map(({ name }) => name));
      for (let turn = 0; turn < one.turns; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      running.delete(one);
      company[one.name] = hadCompany();
      return one.name;
    },
    (name) => reported.push(name),
  );
  return { overlaps, reported, company };
}

test("results are reported in the apps' order, however they finish", async () => {
  const apps = [
    app("slow", 1, { turns: 30 }),
    app("quick", 2, { turns: 1 }),
    app("middle", 3, { turns: 10 }),
  ];
  const alone = await trace(apps, { ...ROOM, limit: 1 });
  const together = await trace(apps, ROOM);

  assert.deepEqual(together.reported, ["slow", "quick", "middle"]);
  assert.deepEqual(alone.reported, together.reported);
  assert.ok(together.overlaps.some((names) => names.length === 3));
  assert.ok(alone.overlaps.every((names) => names.length === 1));
});

test("an app knows whether another ran beside it", async () => {
  const together = await trace(
    [app("a", 6, { turns: 5 }), app("b", 1, { turns: 1 })],
    ROOM,
  );
  const apart = await trace(
    [app("a", 6, { turns: 5 }), app("b", 7, { turns: 1 })],
    ROOM,
  );

  assert.deepEqual(together.company, { a: true, b: true });
  assert.deepEqual(apart.company, { a: false, b: false });
});

test("a run that throws ends the whole check", async () => {
  await assert.rejects(
    runTogether(
      [app("a", 1), app("b", 1)],
      ROOM,
      async ({ name }) => {
        if (name === "b") {
          throw new Error("no clone");
        }
      },
      () => {},
    ),
    /no clone/,
  );
});
