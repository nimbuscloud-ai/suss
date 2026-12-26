import { describe, expect, it } from "vitest";

import { runOrder } from "./runOrder.js";

import type { CallOps, ModuleOps, ValueOps } from "@suss/extractor";

const FILE = "/app/routes.py";

interface Written {
  readonly in?: ValueOps;
  /** Set for a function handed in place to a call. */
  readonly passed?: true;
}

function fn(start: number, { in: around, passed }: Written = {}): ValueOps {
  return {
    site: () => `${FILE}:${start}-${start + 99}`,
    enclosingBody: () => around ?? null,
    passedTo: () => (passed === true ? { call: {} as CallOps, at: 0 } : null),
  } as unknown as ValueOps;
}

function call(at: number, inside: ValueOps | null = null): CallOps {
  return {
    site: () => `${FILE}:${at}-${at + 1}`,
    file: () => FILE,
    enclosingBody: () => inside,
  } as unknown as CallOps;
}

const files = [{ module: { path: () => FILE } as unknown as ModuleOps }];

/** The order over an adapter that says which calls a callee writes, and not which function it is. */
const order = (callees: readonly (readonly [CallOps, CallOps[]])[]) =>
  runOrder(files, () => callees);

describe("the calls that reach a function, from an adapter that only lists the calls its callee writes", () => {
  it("are the calls whose callee writes what the function writes, nested functions included", () => {
    const routes = fn(100);
    const inner = fn(110, { in: routes });
    const written = [call(101, routes), call(111, inner)];
    const first = call(1);
    const second = call(2);

    const { callersOf } = order([
      [first, written],
      [second, written],
      [call(3), []],
    ]);

    expect(callersOf(routes.site?.() ?? "")).toEqual([first, second]);
    expect(callersOf(inner.site?.() ?? "")).toEqual([]);
  });

  it("puts a call in a callback where the function around the callback runs", () => {
    const routes = fn(100);
    const callback = fn(110, { in: routes, passed: true });
    const inCallback = call(111, callback);
    const before = call(1);
    const after = call(9);

    const [run = []] = order([[call(5), [inCallback]]]).runs(
      [after, inCallback, before],
      (one) => one,
      {},
    );

    expect(run.map(({ item }) => item)).toEqual([before, inCallback, after]);
  });
});
