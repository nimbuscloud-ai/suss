import { describe, expect, it } from "vitest";

import {
  call,
  fn,
  madeBy,
  madeByEach,
  parameterOf,
  receiverOf,
} from "./__fixtures__/writtenCalls.js";
import { chainsBehind } from "./chainsBehind.js";

import type { CallOps, ValueOps } from "@suss/extractor";

/** The calls that build a router. */
const ROUTERS = ["new", "orders", "users"];

/** Each chain a value may be the end of, as the sites of its calls. */
function read(
  value: ValueOps,
  callers: Readonly<Record<string, readonly CallOps[]>> = {},
  body: ValueOps | null = null,
): string[] | null {
  const chains = chainsBehind(
    value,
    { body, into: null },
    {
      isStart: (one) => ROUTERS.includes(one.site?.() ?? ""),
      callersOf: (called) => callers[called.site?.() ?? ""] ?? [],
    },
  );
  return (
    chains?.map(({ start, links }) =>
      [start, ...links].map((link) => link.call.site?.()).join(" "),
    ) ?? null
  );
}

/** `fn base() -> Router { Router::new().route("/a", get(a)) }` */
const base: ValueOps = fn(
  "base",
  madeBy(call("a", { on: madeBy(call("new")) })),
);

describe("the links behind a router", () => {
  it("are the ones on its own way when a function builds two", () => {
    const x = call("b", { on: madeBy(call("base for x", { runs: base })) });
    const y = call("c", { on: madeBy(call("base for y", { runs: base })) });

    expect(read(madeBy(x))).toEqual(["new a b"]);
    expect(read(madeBy(y))).toEqual(["new a c"]);
  });

  it("go through a parameter to what the call passes, and to every caller's when none was gone into", () => {
    const logged: ValueOps = fn("logged");
    const router = parameterOf(() => logged, 0);
    const layer = call("layer", { in: logged, on: router });
    Object.assign(logged, { returns: () => [madeBy(layer)] });
    const calls = ["orders", "users"].map((name) =>
      call(`logged(${name})`, { runs: logged, args: [madeBy(call(name))] }),
    );

    expect(calls.map((one) => read(madeBy(one)))).toEqual([
      ["orders layer"],
      ["users layer"],
    ]);
    expect(read(madeBy(layer), { logged: calls }, logged)).toEqual([
      "orders layer",
      "users layer",
    ]);
    expect(read(router, {}, logged)).toBeNull();
  });

  it("are what a function adds to a parameter as well, where it sets the parameter again", () => {
    const limited: ValueOps = fn("limited");
    const router = parameterOf(() => limited, 0);
    const [route, layer] = ["route", "layer"].map((name) =>
      madeBy(call(name, { in: limited, on: router })),
    );
    const unread = { read: () => null } as unknown as ValueOps;
    Object.assign(router, { setAgainTo: () => [route, layer, unread] });
    Object.assign(limited, { returns: () => [router] });

    const made = call("limited()", {
      runs: limited,
      args: [madeBy(call("new"))],
    });
    expect(read(madeBy(made))).toEqual(["new route layer"]);
  });

  it("go through a project's own method to what it is called on", () => {
    const secured: ValueOps = fn("secured");
    const layer = call("layer", { in: secured, on: receiverOf(() => secured) });
    Object.assign(secured, { returns: () => [madeBy(layer)] });
    const secure = call("secure", { runs: secured, on: madeBy(call("new")) });

    expect(read(madeBy(secure))).toEqual(["new layer"]);
  });

  it("are the ones of every value a name is set to, each once", () => {
    const writes = [call("a", { on: madeBy(call("new")) })];
    const router = madeByEach(writes);
    writes.push(call("b", { on: router }));

    expect(read(router)).toEqual(["new a b"]);
  });

  it("don't read behind a value that is no call, or a function whose result isn't known or that only calls itself", () => {
    const field = { read: () => null } as unknown as ValueOps;
    const again: ValueOps = fn("again");
    const inside = call("again()", { in: again, runs: again });
    Object.assign(again, { returns: () => [madeBy(inside)] });

    expect(read(madeBy(call("route", { on: field })))).toBeNull();
    expect(read(madeBy(call("something else")))).toBeNull();
    expect(read(madeBy(call("made", { runs: fn("made") })))).toBeNull();
    expect(read(madeBy(call("start", { runs: again })))).toBeNull();
  });
});
