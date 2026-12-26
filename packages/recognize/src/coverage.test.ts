import { describe, expect, it } from "vitest";

import { coverageBetween, coverageByReturn, runsInside } from "./coverage.js";

import type { Coverage, RouterFlow } from "@suss/extractor";
import type { RanAt } from "./runOrder.js";

const at = (root: string, ...steps: string[]): RanAt => ({ root, steps });

/** A flow where every call runs, but for the ones a test says may not have by the time their function returns. */
function flow(
  byReturn: Readonly<Record<string, Coverage>> = {},
  unseen: readonly string[] = [],
): RouterFlow {
  return {
    covers: () => "always",
    runsByReturn: (site: string) => byReturn[site] ?? "always",
    mayRunUnseen: (fn: string) => unseen.includes(fn),
  } as unknown as RouterFlow;
}

describe("whether a wrapper is registered by the time a route is", () => {
  it("reads a call with no place as written before the route", () => {
    expect(coverageBetween(undefined, at("main", "get"), flow())).toBe(
      "always",
    );
    expect(coverageBetween(at("main", "use"), undefined, flow())).toBe(
      "always",
    );
  });

  it("asks whether the calls into a helper reach its wrapper before it returns", () => {
    const use = at("main", "secure()", "use");
    const get = at("main", "get");

    expect(coverageBetween(use, get, flow())).toBe("always");
    expect(coverageBetween(use, get, flow({ use: "sometimes" }))).toBe(
      "sometimes",
    );
    expect(coverageBetween(use, get, flow({ use: "never" }))).toBe("never");
  });

  it("goes by the wrapper's own function when the route is registered from another root, unless something unseen may run either", () => {
    const use = at("init", "use");
    const get = at("main", "get");

    expect(coverageBetween(use, get, flow({ use: "sometimes" }))).toBe(
      "sometimes",
    );
    expect(coverageBetween(use, get, flow())).toBe("always");
    expect(coverageBetween(use, get, flow({}, ["init"]))).toBe("sometimes");
    expect(coverageBetween(use, get, flow({}, ["main"]))).toBe("sometimes");
  });

  it("is in doubt when one runs inside the other", () => {
    const around = at("main", "routes()");
    const inside = at("main", "routes()", "use");

    expect(coverageBetween(inside, around, flow())).toBe("sometimes");
    expect(coverageBetween(around, inside, flow())).toBe("sometimes");
  });

  it("has run by the return of everything around it only when each step does", () => {
    const use = at("main", "secure()", "use");

    expect(coverageByReturn(undefined, flow())).toBe("always");
    expect(coverageByReturn(use, flow({ "secure()": "sometimes" }))).toBe(
      "sometimes",
    );
    expect(
      coverageByReturn(use, flow({ "secure()": "sometimes", use: "never" })),
    ).toBe("never");
  });
});

describe("whether one call runs inside another", () => {
  it("does when the other's steps lead to it", () => {
    const outer = at("main", "routes()");

    expect(runsInside(at("main", "routes()", "use"), outer)).toBe(true);
    expect(runsInside(at("main", "other()", "use"), outer)).toBe(false);
    expect(runsInside(at("init", "routes()", "use"), outer)).toBe(false);
    expect(runsInside(outer, outer)).toBe(false);
    expect(runsInside(undefined, outer)).toBe(false);
    expect(runsInside(outer, undefined)).toBe(false);
  });
});
