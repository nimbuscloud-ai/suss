import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import { mergeReadShapes } from "./mergedReads.js";
import {
  decidesResponse,
  everyPlaceInResponse,
  placesInResponse,
  readShapeOf,
} from "./responseReads.js";

import type { Predicate, StatusMembers, TypeShape } from "@suss/behavioral-ir";
import type { RawCondition, RawTerminal } from "./index.js";
import type {
  ReadHop,
  ReadStop,
  ResponseRead,
  ResponseReading,
} from "./responseReads.js";

const TERMINAL: RawTerminal = {
  kind: "return",
  statusCode: null,
  body: null,
  exceptionType: null,
  message: null,
  component: null,
  renderTree: null,
  delegateTarget: null,
  emitEvent: null,
  location: { start: 1, end: 1 },
};

/**
 * A made-up program: `request` is the call, a node named `x.m` is the
 * member `m` of `x`, every other node's walk ends where `walks` says, and
 * a node whose name starts with `later` is written after every read.
 */
function reading(
  walks: Record<string, ReadStop<string>[]>,
  asked: string[][] = [],
): ResponseReading<string> {
  return {
    idOf: (node) => node,
    stopsOf: (values) => {
      asked.push([...values]);
      return new Map(values.map((value) => [value, walks[value] ?? []]));
    },
    isRequest: (node) => node === "request" || node === "laterRequest",
    hopOf: (node): ReadHop<string> | null => {
      const dot = node.lastIndexOf(".");
      return dot === -1
        ? null
        : { from: node.slice(0, dot), segments: [node.slice(dot + 1)] };
    },
    writtenAfter: (stop) => stop.startsWith("later"),
  };
}

describe("placesInResponse", () => {
  it("follows a name to the member of the response it was written as", () => {
    const placeOf = placesInResponse(
      ["invoice"],
      reading({
        res: [{ node: "request", path: [] }],
        invoice: [{ node: "res.json", path: ["payer"] }],
      }),
    );

    expect(placeOf("invoice")).toEqual(["json", "payer"]);
  });

  it("asks the walk once for every name the given values lead to", () => {
    const asked: string[][] = [];
    const placeOf = placesInResponse(
      ["invoice.total", "receipt.total"],
      reading(
        {
          invoice: [{ node: "request", path: [] }],
          receipt: [{ node: "request", path: [] }],
        },
        asked,
      ),
    );

    expect([
      placeOf("invoice.total"),
      placeOf("receipt.total"),
      placeOf("invoice.total"),
    ]).toEqual([["total"], ["total"], ["total"]]);
    expect(asked).toEqual([["invoice", "receipt"]]);
  });

  it("places a value whose other walk ends at a literal default", () => {
    const placeOf = placesInResponse(
      ["body"],
      reading({
        body: [
          { node: "request", path: ["data"] },
          { node: "fallback", path: [], written: true },
        ],
      }),
    );

    expect(placeOf("body")).toEqual(["data"]);
  });

  it("leaves a value unplaced when another walk ends at some other call", () => {
    const placeOf = placesInResponse(
      ["resp"],
      reading({
        resp: [
          { node: "request", path: [] },
          { node: "otherRequest", path: [] },
        ],
      }),
    );

    expect(placeOf("resp")).toBeNull();
  });

  describe("a value whose walks reach several places in the response", () => {
    const walks = {
      either: [
        { node: "request", path: ["first"] },
        { node: "request", path: ["second"] },
        { node: "request", path: ["first"] },
      ],
      orOther: [
        { node: "request", path: ["first"] },
        { node: "store", path: [] },
      ],
      many: ["a", "b", "c", "d", "e"].map((name) => ({
        node: "request",
        path: [name],
      })),
    };

    it("has no single place", () => {
      const placeOf = placesInResponse(["either"], reading(walks));

      expect(placeOf("either")).toBeNull();
    });

    it("can be at each of them, once, and so can a member of it", () => {
      const placesOf = everyPlaceInResponse(
        ["either", "either.id"],
        reading(walks),
      );

      expect(placesOf("either")).toEqual([["first"], ["second"]]);
      expect(placesOf("either.id")).toEqual([
        ["first", "id"],
        ["second", "id"],
      ]);
    });

    it("is unplaced when it can be something else, or too many places", () => {
      const placesOf = everyPlaceInResponse(
        ["orOther", "many"],
        reading(walks),
      );

      expect(placesOf("orOther")).toEqual([]);
      expect(placesOf("many")).toEqual([]);
    });
  });

  it("leaves a value unplaced when its walk reaches no request", () => {
    const placeOf = placesInResponse(
      ["cached"],
      reading({ cached: [{ node: "store", path: [] }] }),
    );

    expect(placeOf("cached")).toBeNull();
  });

  it("stops at a name whose walk comes back to itself", () => {
    const placeOf = placesInResponse(
      ["loop"],
      reading({ loop: [{ node: "loop.next", path: [] }] }),
    );

    expect(placeOf("loop")).toBeNull();
  });

  it("leaves a read unplaced when its walk ends at a write that comes after it", () => {
    // `resp = get(a); a = resp["x"]; resp = get(b)`: the walk follows the
    // name to its last write, which the first read never sees.
    const placeOf = placesInResponse(
      ["resp"],
      reading({ resp: [{ node: "laterRequest", path: [] }] }),
    );

    expect(placeOf("resp")).toBeNull();
  });

  it("places a member of the request without asking the walk", () => {
    const asked: string[][] = [];
    const placeOf = placesInResponse(["request.json"], reading({}, asked));

    expect(placeOf("request.json")).toEqual(["json"]);
    expect(asked).toEqual([]);
  });

  it("gives up on a value more steps from the request than it follows", () => {
    const deep = ["res", ..."abcdefghij"].join(".");
    const placeOf = placesInResponse(
      [deep],
      reading({ res: [{ node: "request", path: [] }] }),
    );

    expect(placeOf(deep)).toBeNull();
  });

  it("ends a walk at the request and at a step, and nowhere else", () => {
    const ends: Record<string, boolean> = {};
    const base = reading({ invoice: [{ node: "request", path: [] }] });
    const placeOf = placesInResponse(["invoice"], {
      ...base,
      stopsOf: (values, endsAt) => {
        for (const node of ["request", "res.json", "store"]) {
          ends[node] = endsAt(node);
        }
        return base.stopsOf(values, endsAt);
      },
    });

    expect(placeOf("invoice")).toEqual([]);
    expect(ends).toEqual({ request: true, "res.json": true, store: false });
  });

  it("places a hop with a fallback itself, and checks the fallback when another read uses its value", () => {
    const base = reading({
      body: [{ node: "request.json", path: [] }],
      out: [{ node: "readWithBody", path: [] }],
      outEmpty: [{ node: "readWithLiteral", path: [] }],
      outOther: [{ node: "readWithVar", path: [] }],
      outSame: [{ node: "readWithSame", path: [] }],
      literal: [{ node: "literal", path: [], written: true }],
      other: [{ node: "other", path: [] }],
    });
    const hops: Record<string, ReadHop<string>> = {
      readWithBody: { from: "body", segments: ["data"], otherwise: "body" },
      readWithLiteral: {
        from: "body",
        segments: ["data"],
        otherwise: "literal",
      },
      readWithVar: { from: "body", segments: ["data"], otherwise: "other" },
      readWithSame: {
        from: "body",
        segments: ["data"],
        otherwise: "body.data",
      },
    };
    const placeOf = placesInResponse(
      [
        "readWithBody",
        "out.items",
        "readWithBody.items",
        "readWithLiteral",
        "outEmpty.items",
        "readWithLiteral.items",
        "readWithVar",
        "outOther.items",
        "readWithSame",
        "outSame.items",
      ],
      {
        ...base,
        hopOf: (node) => hops[node] ?? base.hopOf(node),
      },
    );

    expect(placeOf("readWithBody")).toEqual(["json", "data"]);
    expect(placeOf("out.items")).toBeNull();
    expect(placeOf("readWithBody.items")).toBeNull();
    expect(placeOf("readWithLiteral")).toEqual(["json", "data"]);
    expect(placeOf("outEmpty.items")).toEqual(["json", "data", "items"]);
    expect(placeOf("readWithLiteral.items")).toEqual(["json", "data", "items"]);
    expect(placeOf("readWithVar")).toEqual(["json", "data"]);
    expect(placeOf("outOther.items")).toBeNull();
    expect(placeOf("readWithSame")).toEqual(["json", "data"]);
    expect(placeOf("outSame.items")).toEqual(["json", "data", "items"]);
  });

  it("leaves a hop with a cyclic, unplaced or empty-walk fallback unplaced", () => {
    const base = reading({
      body: [{ node: "request.json", path: [] }],
      outCycle: [{ node: "readWithCycle", path: [] }],
      outEmptyWalk: [{ node: "readWithEmptyWalk", path: [] }],
    });
    const hops: Record<string, ReadHop<string>> = {
      readWithCycle: {
        from: "body",
        segments: ["data"],
        otherwise: "readWithCycle",
      },
      readWithEmptyWalk: {
        from: "body",
        segments: ["data"],
        otherwise: "untracked",
      },
      readOffUnplaced: {
        from: "untracked",
        segments: ["data"],
        otherwise: "body",
      },
    };
    const placeOf = placesInResponse(
      [
        "readWithCycle",
        "outCycle.items",
        "readWithEmptyWalk",
        "outEmptyWalk.items",
        "readOffUnplaced",
      ],
      {
        ...base,
        hopOf: (node) => hops[node] ?? base.hopOf(node),
      },
    );

    expect(placeOf("readWithCycle")).toEqual(["json", "data"]);
    expect(placeOf("outCycle.items")).toBeNull();
    expect(placeOf("readWithEmptyWalk")).toEqual(["json", "data"]);
    expect(placeOf("outEmptyWalk.items")).toBeNull();
    expect(placeOf("readOffUnplaced")).toBeNull();
  });
});

describe("decidesResponse", () => {
  const members: StatusMembers = {
    members: new Set(["status", "ok"]),
    body: new Set(["json"]),
  };
  const guard = (structured: Predicate | null): RawCondition => ({
    sourceText: "guard",
    structured,
    polarity: "positive",
    source: "explicit",
  });
  const read = (property: string): Predicate => ({
    type: "truthinessCheck",
    subject: {
      type: "derived",
      from: { type: "dependency", name: "res", accessChain: [] },
      derivation: { type: "propertyAccess", property },
    },
    negated: false,
  });

  it("picks a test on a status member, and one nobody could parse", () => {
    const decides = decidesResponse(members);
    expect(decides(guard(read("ok")))).toBe(true);
    expect(decides(guard(null))).toBe(true);
    expect(decides(guard(read("exists")))).toBe(false);
  });
});

describe("readShapeOf", () => {
  it("nests reads that share a member, with each field unknown", () => {
    expect(
      readShapeOf([
        { path: ["json", "payer", "name"] },
        { path: ["json", "total"] },
        { path: ["json", "payer"] },
      ]),
    ).toEqual({
      type: "record",
      properties: {
        json: {
          type: "record",
          properties: {
            total: { type: "unknown" },
            payer: {
              type: "record",
              properties: { name: { type: "unknown" } },
            },
          },
        },
      },
    });
  });

  it("is null when nothing was read", () => {
    expect(readShapeOf([{ path: [] }])).toBeNull();
  });

  it.each(["constructor", "__proto__"])(
    "keeps a field called %s, which every object inherits",
    (name) => {
      const unknown = { type: "unknown" };
      const id = { type: "record", properties: { id: unknown } };
      const field = (value: unknown) => ({
        type: "record",
        properties: Object.fromEntries([[name, value]]),
      });
      expect(JSON.stringify(readShapeOf([{ path: [name] }]))).toBe(
        JSON.stringify(field(unknown)),
      );
      expect(JSON.stringify(readShapeOf([{ path: [name, "id"] }]))).toBe(
        JSON.stringify(field(id)),
      );
    },
  );

  it("marks a record null-safe only when every read off it is", () => {
    // `body.parent?.name` and `body.parent?.id`, then `body.owner?.name`
    // beside a plain `body.owner.id`.
    const shape = readShapeOf([
      { path: ["json", "parent", "name"], nullSafeAt: new Set([2]) },
      { path: ["json", "parent", "id"], nullSafeAt: new Set([2]) },
      { path: ["json", "owner", "name"], nullSafeAt: new Set([2]) },
      { path: ["json", "owner", "id"] },
    ]);
    expect(shape).toEqual({
      type: "record",
      properties: {
        json: {
          type: "record",
          properties: {
            parent: {
              type: "record",
              properties: {
                name: { type: "unknown" },
                id: { type: "unknown" },
              },
              nullSafe: true,
            },
            owner: {
              type: "record",
              properties: {
                name: { type: "unknown" },
                id: { type: "unknown" },
              },
            },
          },
        },
      },
    });
  });

  describe("a field the code can do without", () => {
    const needed = { type: "unknown" };
    const optional = optionalShape({ type: "unknown" });
    const another = (path: string, of: string, among: number) => ({
      path: [path],
      whenMissing: { is: "another" as const, of, among },
    });
    const tested = (path: string) => ({
      path: [path],
      whenMissing: { is: "tested" as const },
    });
    const named = (path: string) => ({
      path: [path],
      whenMissing: { is: "named" as const },
    });

    it("lists the fields that one expression takes the first of", () => {
      expect(
        readShapeOf([another("a", "a ?? b", 2), another("b", "a ?? b", 2)]),
      ).toEqual({
        type: "record",
        properties: { a: optional, b: optional },
        requiredAnyOf: [{ keys: ["a", "b"] }],
      });
      // `a ?? b ?? "failed"` has a value whatever the body sends.
      expect(
        readShapeOf([another("a", "chain", 3), another("b", "chain", 3)]),
      ).toEqual({
        type: "record",
        properties: { a: optional, b: optional },
        readsWithDefault: [{ paths: [["a"], ["b"]] }],
      });
    });

    it("needs the field when any other read of it does, unless a test came before that read", () => {
      const reads = [another("a", "a ?? b", 2), another("b", "a ?? b", 2)];
      expect(readShapeOf([...reads, { path: ["a"] }])).toEqual({
        type: "record",
        properties: { a: needed, b: optional },
      });
      // `body.a ? body.a : 0`
      expect(
        readShapeOf([tested("a"), { path: ["a"], shownAt: new Set([0]) }]),
      ).toEqual({
        type: "record",
        properties: { a: optional },
      });
      // `if (body.a) { log(); } return body.a;`
      expect(readShapeOf([tested("a"), { path: ["a"] }])).toEqual({
        type: "record",
        properties: { a: needed },
      });
    });

    it("leaves a name to the reads made through it", () => {
      expect(readShapeOf([named("a")])).toEqual({
        type: "record",
        properties: { a: needed },
      });
      expect(readShapeOf([named("a"), another("a", "a ?? 0", 2)])).toEqual({
        type: "record",
        properties: { a: optional },
        readsWithDefault: [{ paths: [["a"]] }],
      });
    });

    it("does without an object it asks for first, and needs its fields when it's there", () => {
      // `body.a ? body.a.id : ""`
      const shown = { shownAt: new Set([0]), nullSafeAt: new Set([1]) };
      const id = {
        type: "record",
        properties: { id: { type: "unknown" } },
      } as const;
      expect(
        readShapeOf([tested("a"), { path: ["a", "id"], ...shown }]),
      ).toEqual({
        type: "record",
        properties: { a: optionalShape({ ...id, nullSafe: true }) },
      });
      // `if (body.a) { log(); } return body.a.id;`
      expect(readShapeOf([tested("a"), { path: ["a", "id"] }])).toEqual({
        type: "record",
        properties: { a: id },
      });
    });

    it("needs what the program throws without, except on a branch that throws too", () => {
      // `if (!body.a) { throw new Error(); }`, then `body.a.id`
      const thrown = { thrownWithoutAt: new Set([0]) };
      const reads = [
        { path: ["a"], ...thrown },
        { path: ["a", "id"], ...thrown, nullSafeAt: new Set([1]) },
      ];
      const id: TypeShape = {
        type: "record",
        properties: { id: { type: "unknown" } },
        nullSafe: true,
      };
      const shapeOn = (kind: RawTerminal["kind"], more = {}) =>
        readShapeOf(reads, { terminal: { ...TERMINAL, kind }, ...more });
      expect(readShapeOf(reads)).toEqual({
        type: "record",
        properties: { a: id },
      });
      expect(shapeOn("return")).toEqual({
        type: "record",
        properties: { a: id },
      });
      const without = {
        type: "record",
        properties: { a: optionalShape(id) },
      };
      expect(shapeOn("throw")).toEqual(without);
      // Go's `return nil, errors.New(..)`.
      expect(shapeOn("return", { mayReturnFailure: true })).toEqual(without);
    });

    it("needs an object that a read goes through without a test, whatever that read has for its own field", () => {
      // `if (body.a) { use(body.a.id); } return body.a.name ?? "";`
      const shown = { shownAt: new Set([0]), nullSafeAt: new Set([1]) };
      expect(
        readShapeOf([
          tested("a"),
          { path: ["a", "id"], ...shown },
          { path: ["a", "name"], whenMissing: { is: "tested" } },
        ]),
      ).toEqual({
        type: "record",
        properties: {
          a: { type: "record", properties: { id: needed, name: optional } },
        },
      });
    });

    it("does without an object it has a default for only when it needs none of its fields", () => {
      // `(body.a ?? {}).id ?? ""`, then `(body.a ?? {}).id`.
      const a = another("a", "a ?? {}", 2);
      const id = another("id", "id ?? ''", 2).whenMissing;
      expect(
        readShapeOf([a, { path: ["a", "id"], whenMissing: id }]),
      ).toMatchObject({
        properties: {
          a: optionalShape({
            type: "record",
            properties: { id: optionalShape({ type: "unknown" }) },
          }),
        },
      });
      expect(readShapeOf([a, { path: ["a", "id"] }])).toEqual({
        type: "record",
        properties: { a: { type: "record", properties: { id: needed } } },
        readsWithDefault: [{ paths: [["a"]] }],
      });
    });
  });

  it("leaves the steps a name's own expression took to that expression", () => {
    // `const next = body.page?.next; use(next)`, then the same with `body.page.next`.
    const through = { path: ["page", "next"], readElsewhere: 2 };
    const page = (more: object) => ({
      type: "record",
      properties: {
        page: {
          type: "record",
          properties: { next: { type: "unknown" } },
          ...more,
        },
      },
    });
    expect(
      readShapeOf([
        { path: ["page", "next"], nullSafeAt: new Set([1]) },
        through,
      ]),
    ).toEqual(page({ nullSafe: true }));
    expect(readShapeOf([{ path: ["page", "next"] }, through])).toEqual(
      page({}),
    );
    expect(readShapeOf([through])).toEqual(page({}));
  });

  describe("fields the code only hands on", () => {
    // `return order`, where an order has an id and a customer with a name.
    const handedOn = ["id", "customer", "customer.name"].map((path) => ({
      path: ["json", ...path.split(".")],
      whenMissing: { is: "handedOn" } as const,
    }));
    const unknown: TypeShape = { type: "unknown" };
    const mayNeed = optionalShape(unknown);
    const customer: TypeShape = {
      type: "record",
      properties: { name: mayNeed },
      handedOn: ["name"],
    };
    const whole: TypeShape = {
      type: "record",
      properties: {
        json: {
          type: "record",
          properties: { id: mayNeed, customer: optionalShape(customer) },
          handedOn: ["id", "customer"],
        },
      },
    };
    const jsonOf = (reads: ResponseRead[]) => {
      const shape = readShapeOf([...handedOn, ...reads]);
      return shape?.type === "record" ? shape.properties.json : undefined;
    };

    it("lists them, and needs none of them", () => {
      expect(readShapeOf(handedOn)).toEqual(whole);
    });

    it("leaves out one that the code also reads or tests", () => {
      expect(jsonOf([{ path: ["json", "id"] }])).toMatchObject({
        properties: { id: unknown },
        handedOn: ["customer"],
      });
      expect(
        jsonOf([{ path: ["json", "id"], whenMissing: { is: "tested" } }]),
      ).toMatchObject({
        properties: { id: mayNeed },
        handedOn: ["customer"],
      });
      expect(jsonOf([{ path: ["json", "customer", "name"] }])).toEqual({
        type: "record",
        properties: {
          id: mayNeed,
          customer: { type: "record", properties: { name: unknown } },
        },
        handedOn: ["id"],
      });
    });

    it("keeps one when two readers are merged, unless either of them reads it", () => {
      const reads = (...path: string[]) =>
        readShapeOf([{ path: ["json", ...path] }]);

      expect(mergeReadShapes(whole, whole)).toEqual(whole);
      expect(mergeReadShapes(whole, reads("total"))).toMatchObject({
        properties: { json: { handedOn: ["id", "customer"] } },
      });
      expect(mergeReadShapes(whole, reads("id"))).toMatchObject({
        properties: {
          json: { properties: { id: unknown }, handedOn: ["customer"] },
        },
      });
    });
  });

  it("counts a read through a name for the steps after the name", () => {
    // `const page = body?.page; if (page) { use(page.next); }`
    expect(
      readShapeOf([
        { path: ["page"], nullSafeAt: new Set([0]) },
        { path: ["page", "next"], readElsewhere: 1 },
      ]),
    ).toEqual({
      type: "record",
      properties: {
        page: { type: "record", properties: { next: { type: "unknown" } } },
      },
      nullSafe: true,
    });
  });

  it("leaves a later step plain after a null-safe one earlier in the chain", () => {
    // `body?.parent.name`: a null body short-circuits, a null parent throws.
    expect(
      readShapeOf([
        { path: ["json", "parent", "name"], nullSafeAt: new Set([1]) },
      ]),
    ).toEqual({
      type: "record",
      properties: {
        json: {
          type: "record",
          properties: {
            parent: {
              type: "record",
              properties: { name: { type: "unknown" } },
            },
          },
          nullSafe: true,
        },
      },
    });
  });
});
