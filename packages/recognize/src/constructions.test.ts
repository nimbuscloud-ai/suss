import { describe, expect, it } from "vitest";

import {
  type Construction,
  constructions,
  isAmong,
  isSame,
} from "./constructions.js";

import type { CallOps, ValueOps } from "@suss/extractor";

/** A function, with what it returns. */
function fn(site: string, ...returns: ValueOps[]): ValueOps {
  return { site: () => site, returns: () => returns } as unknown as ValueOps;
}

interface Written {
  readonly runs?: ValueOps | null | undefined;
  readonly in?: ValueOps;
  readonly on?: ValueOps;
  readonly args?: readonly ValueOps[];
}

/** A call to a function outside the project, unless it says which it runs. */
function call(site: string, written: Written = {}): CallOps {
  const { runs = null, on = null, args = [] } = written;
  return {
    site: () => site,
    functionCalled: () => runs,
    enclosingBody: () => written.in ?? null,
    receiverValue: () => on,
    valueAt: (at: number) => args[at] ?? null,
  } as unknown as CallOps;
}

/** A name set to a call. */
function madeBy(made: CallOps): ValueOps {
  return { asCall: () => made } as unknown as ValueOps;
}

function fieldOf(object: ValueOps): ValueOps {
  return { read: () => ({ object }) } as unknown as ValueOps;
}

function parameterOf(of: () => ValueOps, at: number): ValueOps {
  return {
    parameterAt: (one: ValueOps) =>
      one.site?.() === of().site?.() ? at : null,
  } as unknown as ValueOps;
}

function receiverOf(of: () => ValueOps): ValueOps {
  return {
    isReceiverOf: (one: ValueOps) => one.site?.() === of().site?.(),
  } as unknown as ValueOps;
}

function reading(
  callers: Readonly<Record<string, readonly CallOps[] | null>> = {},
  looped: readonly string[] = [],
) {
  return constructions({
    callersOf: (site) => callers[site] ?? null,
    loopAround: (site) => (looped.includes(site) ? "loop" : null),
  });
}

/** `func New() *Server { return &Server{router: router()} }`, called for `a` and for `b`. */
const literal = call("literal");
const New = fn("New", madeBy(literal));
Object.assign(literal, { enclosingBody: () => New });
const a = madeBy(call("a", { runs: New }));
const b = madeBy(call("b", { runs: New }));
const router = call("router", { in: New });
const at = call("at");

const from = (caller: string): Construction => ({
  site: "literal",
  body: "New",
  isOwner: true,
  calls: [caller],
});

describe("which object a router belongs to", () => {
  it("is the one built where the call that led there says", () => {
    const reads = reading();

    expect(reads.of(fieldOf(a), at)).toEqual([from("a")]);
    expect(reads.of(fieldOf(b), at)).toEqual([from("b")]);
  });

  it("is each object a method is called on, in the method", () => {
    const routes: ValueOps = fn("routes");
    const get = call("get", { in: routes });
    const self = receiverOf(() => routes);
    const reads = reading({
      routes: [call("a.routes", { on: a }), call("b.routes", { on: b })],
    });

    expect(reads.of(fieldOf(self), get)).toEqual([from("a"), from("b")]);
  });

  it("is the one the call gone into passes, for a parameter", () => {
    const place: ValueOps = fn("place");
    const mount = call("mount", { in: place });
    const server = parameterOf(() => place, 0);
    const placing = call("place(b)", { args: [b], runs: place });
    const into = { callee: place, call: placing, outer: null };

    expect(reading().of(fieldOf(server), mount, into)).toEqual([from("b")]);
  });

  it("can't be told for a field of a field, a value that is no call, or a method with a caller out of sight", () => {
    const routes: ValueOps = fn("routes");
    const get = call("get", { in: routes });
    const plain = { text: () => "x" } as unknown as ValueOps;

    expect(reading().of(null, at)).toBeNull();
    expect(reading().of(fieldOf(fieldOf(a)), at)).toBeNull();
    expect(reading().of(plain, at)).toBeNull();
    expect(
      reading({ routes: null }).of(fieldOf(receiverOf(() => routes)), get),
    ).toBeNull();
  });

  it("can't be told in a loop, for a function that returns either of two, or for a call whose function isn't known", () => {
    const either = fn("either", madeBy(call("x")), madeBy(call("y")));
    const unknown = call("unknown");
    Object.assign(unknown, { functionCalled: () => undefined });

    expect(reading({}, ["a"]).of(a, at)).toBeNull();
    expect(reading().of(madeBy(call("e", { runs: either })), at)).toBeNull();
    expect(reading().of(madeBy(unknown), at)).toBeNull();
  });
});

describe("what a library's call builds", () => {
  const under = fn("under");
  const group = call("group", { in: under });
  const into = (callee: ValueOps) => ({
    callee,
    call: call("under(v1)"),
    outer: null,
  });

  it("is told by the call into its function, and isn't without one", () => {
    expect(reading().madeIn(group, into(under))?.calls).toEqual(["under(v1)"]);
    expect(reading().madeIn(group, into(fn("other")))).toBeNull();
    expect(reading({}, ["group"]).madeIn(group, into(under))).toBeNull();
    expect(reading().madeIn(call("top"), into(under))?.calls).toEqual([]);
  });
});

describe("which object a call registers on, some functions in", () => {
  const add: ValueOps = fn("Add");
  const get = call("get", { in: add });
  const on = fieldOf(receiverOf(() => add));

  it("is the one the first call is made on, through the calls in between", () => {
    const addV1: ValueOps = fn("AddV1");
    const inner = call("s.Add", { in: addV1, on: receiverOf(() => addV1) });
    const outer = call("b.AddV1", { on: b });
    const reads = reading({ Add: [call("a.Add", { on: a }), inner] });

    expect(reads.reachedFrom(on, get, { callee: addV1, call: outer })).toEqual([
      from("b"),
    ]);
  });

  it("can't be told when no call leads there, when functions call one another, or when there are too many ways", () => {
    const start = { callee: fn("start"), call: call("start()", { on: a }) };
    const again = call("s.Add again", { in: add });
    const ways = Array.from({ length: 20 }, (_, i) =>
      call(`way ${i}`, { in: start.callee, on: a }),
    );
    const deep = Object.fromEntries(
      ["Add", "1", "2", "3", "4", "5", "6"].map((name, i) => [
        name,
        [call(`to ${name}`, { in: fn(String(i + 1)) })],
      ]),
    );

    expect(reading({ Add: [] }).reachedFrom(on, get, start)).toBeNull();
    expect(reading({ Add: [again] }).reachedFrom(on, get, start)).toBeNull();
    expect(reading({ Add: ways }).reachedFrom(on, get, start)).toBeNull();
    expect(reading(deep).reachedFrom(on, get, start)).toBeNull();
  });
});

describe("whether each object has a router of its own", () => {
  const owners = [from("a"), from("b")];

  it("is so when both are built in one function, or in a constructor", () => {
    const init: ValueOps = { ...fn("init"), isConstructor: () => true };
    const inside = call("router", { in: init });

    expect(reading().hasOneEach(router, owners)).toBe(true);
    expect(reading().hasOneEach(inside, owners)).toBe(true);
  });

  it("is so for routers themselves when they come from that call", () => {
    const one = { ...from("a"), site: "router", isOwner: false };

    expect(reading().hasOneEach(router, [one])).toBe(true);
    expect(reading().hasOneEach(call("other"), [one])).toBe(false);
  });

  it("isn't when a loop builds it, or when it is built at the top of a file for a field", () => {
    expect(reading({}, ["router"]).hasOneEach(router, owners)).toBe(false);
    expect(reading().hasOneEach(call("top"), owners)).toBe(false);
  });

  it("is so when a method sets the field once on each, and isn't when it runs again on one", () => {
    const init = fn("init");
    const inside = call("router", { in: init });
    const once = [call("a.init", { on: a }), call("b.init", { on: b })];
    const again = [...once, call("a.init again", { on: a })];

    expect(reading({ init: once }).hasOneEach(inside, owners)).toBe(true);
    expect(reading({ init: again }).hasOneEach(inside, owners)).toBe(false);
    expect(reading({ init: once }, ["a.init"]).hasOneEach(inside, owners)).toBe(
      false,
    );
  });
});

describe("whether two constructions are of one object", () => {
  const direct = { ...from("a"), site: "router", isOwner: false };

  it("goes by the calls that led there, as far as both have them", () => {
    expect(isSame(from("a"), from("a"))).toBe(true);
    expect(isSame(from("a"), from("b"))).toBe(false);
    expect(isSame({ ...from("a"), calls: ["a", "main"] }, from("a"))).toBe(
      true,
    );
  });

  it("takes an object and the router built beside it for one", () => {
    expect(isSame(from("a"), direct)).toBe(true);
    expect(isSame(from("a"), { ...direct, body: "init" })).toBeNull();
    expect(isSame(from("a"), { ...from("a"), site: "other" })).toBe(false);
  });

  it("is in doubt among several only when none is known to be it", () => {
    const unsure = { ...direct, body: "init" };

    expect(isAmong([from("b"), from("a")], from("a"))).toBe(true);
    expect(isAmong([from("b"), unsure], from("a"))).toBeNull();
    expect(isAmong([from("b")], from("a"))).toBe(false);
  });
});
