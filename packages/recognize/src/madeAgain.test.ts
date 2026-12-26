import { describe, expect, it } from "vitest";

import { madeAgain } from "./madeAgain.js";

import type { CallOps, ValueOps } from "@suss/extractor";

const FILE = "/app/main.go";
const TEST_FILE = "/app/main_test.go";

/** A function at lines of a file, a program when it is one of the test's `mains`. */
function fn(start: number, file = FILE): ValueOps {
  return { site: () => `${file}:${start}-${start + 9}` } as ValueOps;
}

function call(at: number, inside: ValueOps | null, file = FILE): CallOps {
  return {
    site: () => `${file}:${at}-${at + 1}`,
    file: () => file,
    enclosingBody: () => inside,
  } as unknown as CallOps;
}

const siteOf = (one: ValueOps | CallOps): string => one.site?.() ?? "";

function reading(
  callers: ReadonlyMap<ValueOps, readonly CallOps[]>,
  mains: readonly ValueOps[] = [],
  loops: ReadonlyMap<CallOps, string> = new Map(),
) {
  const bySite = new Map([...callers].map(([to, by]) => [siteOf(to), by]));
  const looped = new Map([...loops].map(([one, loop]) => [siteOf(one), loop]));
  const programs = new Set(mains.map(siteOf));
  return madeAgain({
    callersOf: (site) => bySite.get(site) ?? [],
    starts: {
      startOf: (site) => (programs.has(site) ? "program" : null),
      isTest: (file) => file === TEST_FILE,
    },
    loopAround: (site) => looped.get(site) ?? null,
  });
}

describe("whether one call builds several routers", () => {
  const build = fn(100);
  const built = call(101, build);
  const main = fn(200);
  const other = fn(300);
  const used = call(209, main);

  it("does when one program calls the function around it twice", () => {
    const twice = [call(201, main), call(202, main)];

    expect(reading(new Map([[build, twice]]), [main])(built, used)).toBe(true);
    expect(
      reading(new Map([[build, twice.slice(1)]]), [main])(built, used),
    ).toBe(false);
  });

  it("doesn't when two programs call it once each, or when the second call is a test's", () => {
    const callers = [call(201, main), call(301, other)];
    const test = fn(100, TEST_FILE);

    expect(
      reading(new Map([[build, callers]]), [main, other])(built, used),
    ).toBe(false);
    expect(
      reading(
        new Map([[build, [call(201, main), call(101, test, TEST_FILE)]]]),
        [main],
      )(built, used),
    ).toBe(false);
  });

  it("follows the callers up to the programs, through a function that both of them run", () => {
    const shared = fn(400);
    const first = fn(500);
    const second = fn(600);
    const callers = new Map([
      [build, [call(501, first), call(601, second)]],
      [first, [call(201, main)]],
      [second, [call(401, shared)]],
      [shared, [call(301, other)]],
    ]);

    expect(reading(callers, [main, other])(built, used)).toBe(false);
    callers.set(shared, [call(301, other), call(202, main)]);
    expect(reading(callers, [main, other])(built, used)).toBe(true);
  });

  it("may when a caller is at the top of a file or in a function nothing is seen to call", () => {
    const uncalled = fn(700);

    expect(
      reading(new Map([[build, [call(1, null), call(201, main)]]]), [main])(
        built,
        used,
      ),
    ).toBe(true);
    expect(
      reading(new Map([[build, [call(701, uncalled), call(201, main)]]]), [
        main,
      ])(built, used),
    ).toBe(true);
  });

  it("goes on up past a function that is called once", () => {
    const outer = fn(400);
    const callers = new Map([
      [build, [call(401, outer)]],
      [outer, [call(201, main), call(202, main)]],
    ]);

    expect(reading(callers, [main])(built, used)).toBe(true);
  });

  it("doesn't for a use in the function that builds it, or one inside the same loop", () => {
    const loop = `${FILE}:200-207`;
    const inLoop = call(201, main);
    const callers = new Map([[build, [call(201, main), call(202, main)]]]);
    const looping = reading(new Map(), [main], new Map([[inLoop, loop]]));

    expect(reading(callers, [main])(built, call(105, build))).toBe(false);
    expect(looping(inLoop, call(205, main))).toBe(false);
    expect(looping(inLoop, used)).toBe(true);
  });
});
