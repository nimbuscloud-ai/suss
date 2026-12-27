/**
 * Which routes and which middleware are left for one way to a route, over
 * a language whose functions have one parameter and whose conditions are
 * reads of it. The Go adapter's tests have the same in Go programs.
 */

import { describe, expect, it } from "vitest";

import { constant, hole, truthinessFrom } from "@suss/values";

import { RoutesRun } from "./routesRun.js";

import type { CallOps, RouteOutcome } from "@suss/extractor";
import type { TruthTable, Value } from "@suss/values";
import type { RouteFunctions } from "./routesRun.js";

interface Fn {
  readonly name: string;
  /** The loop or the function this one is written in. */
  readonly in?: Fn;
}

/** A call, or the value it passes. */
interface Place {
  readonly name: string;
  readonly in?: Fn;
  readonly passes?: Value;
  /** Whether it only runs when the function's parameter is true. */
  readonly isConditional?: boolean;
}

type Node = Fn | Place;

const unsettled = (): null => null;

const TRUTH: TruthTable = {
  constant: ({ options }) =>
    options.length === 1 ? options[0] === true : null,
  string: unsettled,
  sequence: unsettled,
  unbounded: unsettled,
  record: unsettled,
  hole: unsettled,
  ref: unsettled,
  deferred: unsettled,
};

const language = (
  places: readonly Place[],
  mayRunAgain: (fn: Node) => boolean = () => false,
): RouteFunctions<Node> => {
  const reads = new Map<Node, Node>();
  const readIn = (fn: Node): Node => {
    const read = reads.get(fn) ?? { name: `writable in ${fn.name}` };
    reads.set(fn, read);
    return read;
  };
  return {
    callAt: (site) => places.find(({ name }) => name === site) ?? null,
    scopes: (callBefore) => ({
      around: (node) => node.in ?? null,
      namesGiven: (fn) => {
        const at = callBefore(fn);
        return at === null
          ? { kind: "nothing" }
          : {
              kind: "calls",
              parameters: [readIn(fn)],
              calls: [{ at, passes: [at] }],
            };
      },
      conditionsBefore: (node, fn) =>
        "isConditional" in node && node.isConditional === true
          ? [{ condition: readIn(fn), comesOut: true }]
          : [],
      namesSetBy: (name) => [{ name, path: [] }],
      readsOf: () => [],
      idOf: ({ name }) => name,
    }),
    mayRunAgain,
    read: (node, given) =>
      given.get(node) ??
      ("passes" in node && node.passes !== undefined
        ? node.passes
        : hole("value")),
    truthiness: truthinessFrom(TRUTH),
  };
};

const call = ({ name }: Place): CallOps =>
  ({ site: () => name }) as unknown as CallOps;

const route = (
  entry: Place,
  through: readonly Place[],
  unread: readonly Place[] = [],
): RouteOutcome =>
  ({
    kind: "route",
    entry: { form: "call", call: call(entry) },
    through: through.map(call),
    wrappersUnread: unread.map((one) => ({
      call: call(one),
      reason: "conditional",
    })),
  }) as unknown as RouteOutcome;

const main: Fn = { name: "main" };
const resource: Fn = { name: "resource" };

const passing = (name: string, passes: Value, caller = main): Place => ({
  name,
  in: caller,
  passes,
});

const post: Place = { name: "post", in: resource, isConditional: true };
const get: Place = { name: "get", in: resource };
const use: Place = { name: "use", in: resource, isConditional: true };

describe("the outcomes of a route table", () => {
  const closed = passing("closed", constant(false));
  const open = passing("open", constant(true));
  const unread = passing("unread", hole("value"));

  const kept = (
    entry: Place,
    way: readonly Place[],
    around: readonly Place[] = [],
  ): RouteOutcome[] =>
    new RoutesRun(language([entry, ...way, ...around])).of([
      route(entry, way, around),
    ]);

  it("leaves a route out for the caller that passes false", () => {
    expect(kept(post, [closed])).toEqual([]);
    expect(kept(post, [open])).toHaveLength(1);
    expect(kept(post, [unread])).toHaveLength(1);
    expect(kept(get, [closed])).toHaveLength(1);
  });

  it("leaves out a call further up the way that doesn't run", () => {
    const more: Fn = { name: "more" };
    const calls: Place = { name: "calls", in: resource, isConditional: true };
    const put: Place = { name: "put", in: more };
    expect(kept(put, [closed, calls])).toEqual([]);
    expect(kept(put, [open, calls])).toHaveLength(1);
  });

  it("finds the function around a call that is in a loop", () => {
    const loop: Fn = { name: "loop", in: resource };
    const each: Place = { name: "each", in: loop };
    const inner: Fn = { name: "inner" };
    const put: Place = { name: "put", in: inner, isConditional: true };
    const passed = passing("passed", constant(false), loop);
    expect(kept(each, [open])).toHaveLength(1);
    expect(kept(put, [open, passed])).toEqual([]);
  });

  it("keeps a route in a function that may run again, and only asks that about one it would leave out", () => {
    const asked: string[] = [];
    const left = (entry: Place, caller: Place): number => {
      const again = ({ name }: Node): boolean => {
        asked.push(`${entry.name} for ${caller.name}: ${name}`);
        return true;
      };
      return new RoutesRun(language([entry, caller], again)).of([
        route(entry, [caller]),
      ]).length;
    };
    expect([left(post, closed), left(post, open), left(get, closed)]).toEqual([
      1, 1, 1,
    ]);
    expect(asked).toEqual(["post for closed: resource"]);
  });

  it("evaluates a condition once for all the routes and callers with the same values", () => {
    const put: Place = { ...post, name: "put" };
    const alsoClosed = passing("alsoClosed", constant(false));
    const spoken = language([post, put, closed, alsoClosed, open]);
    const evaluated: string[] = [];
    const routesRun = new RoutesRun({
      ...spoken,
      read: (node, given) => {
        evaluated.push(node.name);
        return spoken.read(node, given);
      },
    });
    const outcomes = [closed, alsoClosed, open].flatMap((caller) => [
      route(post, [caller]),
      route(put, [caller]),
    ]);
    expect(routesRun.of(outcomes)).toEqual(outcomes.slice(4));
    expect(evaluated).toEqual([
      "closed",
      "writable in resource",
      "alsoClosed",
      "open",
      "writable in resource",
    ]);
  });

  it("leaves out middleware the caller turns off", () => {
    const [off] = kept(get, [closed], [use]);
    const [on] = kept(get, [open], [use]);
    expect(off).toMatchObject({ wrappersUnread: [] });
    expect(on).toMatchObject({ wrappersUnread: [{ reason: "conditional" }] });
  });

  it("keeps an outcome that no call registered", () => {
    const written = {
      kind: "route",
      entry: { form: "element" },
    } as unknown as RouteOutcome;
    const link = { kind: "unread", link: {} } as unknown as RouteOutcome;
    expect(new RoutesRun(language([])).of([written, link])).toEqual([
      written,
      link,
    ]);
  });
});

describe("a route at one mount", () => {
  it("reads what the mount passes to the function that builds the router", () => {
    const closed = passing("mount /tags", constant(false));
    const open = passing("mount /albums", constant(true));
    const routesRun = new RoutesRun(language([closed, open, post]));
    expect(routesRun.isLeftOutAt(route(post, []), closed.name)).toBe(true);
    expect(routesRun.isLeftOutAt(route(post, []), open.name)).toBe(false);
  });
});
