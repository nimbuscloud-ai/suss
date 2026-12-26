import { describe, expect, it } from "vitest";

import { testTruthiness } from "./testLowering.js";
import { itemsOf, TimesRun } from "./timesRun.js";
import {
  constant,
  constantOf,
  hole,
  literalOf,
  record,
  sequence,
  text,
  type Value,
} from "./value.js";

import type { NamesGiven, ScopesOf } from "./timesRun.js";

/** A node of the smallest language `ScopesOf` can describe. */
interface Place {
  readonly name: string;
  readonly scope: Place | null;
  readonly gives?: NamesGiven<Place>;
  /** The conditions before it, each a name that has to be true. */
  readonly when?: readonly Place[];
  /** The parts a declaration takes a value apart into, by the key of each. */
  readonly parts?: Readonly<Record<string, Place>>;
  readonly value?: Value;
}

const place = (
  name: string,
  scope: Place | null = null,
  extra: Partial<Place> = {},
): Place => ({ name, scope, ...extra });

const scopes: ScopesOf<Place> = {
  around: ({ scope }) => scope,
  namesGiven: ({ gives }) => gives ?? { kind: "nothing" },
  conditionsBefore: ({ when = [] }) =>
    when.map((condition) => ({ condition, comesOut: true })),
  namesSetBy: (declared) =>
    declared.parts === undefined
      ? [{ name: declared, path: [] }]
      : Object.entries(declared.parts).map(([key, name]) => ({
          name,
          path: [key],
        })),
  readsOf: () => [],
  idOf: ({ name }) => name,
};

const run = (language = scopes): TimesRun<Place> =>
  new TimesRun(
    language,
    (node, given) => given.get(node) ?? node.value ?? hole("value"),
    testTruthiness,
  );

/** What each of these is, each time the place runs. */
function timesAt(
  at: Place,
  names: readonly Place[],
  language?: ScopesOf<Place>,
): (string | number | null)[][] {
  return run(language)
    .of(at)
    .map((given) =>
      names.map((one) => {
        const value = given.get(one) ?? hole("value");
        const known = literalOf(value) ?? constantOf(value);
        return typeof known === "boolean" || known === undefined ? null : known;
      }),
    );
}

const files = place("files", null, {
  value: sequence([text("a.js"), text("b.js")]),
});

describe("TimesRun", () => {
  it("runs a place outside every loop once", () => {
    expect(run().of(place("at"))).toEqual([new Map()]);
  });

  it("runs the body of a loop once for each element, with its position", () => {
    const file = place("file");
    const index = place("index");
    const loop = place("loop", null, {
      gives: { kind: "each", over: files, element: file, position: index },
    });
    expect(timesAt(place("at", loop), [file, index])).toEqual([
      ["a.js", 0],
      ["b.js", 1],
    ]);
  });

  it("runs the body once, with the name unread, for a list it can't read", () => {
    const file = place("file");
    const loop = place("loop", null, {
      gives: { kind: "each", over: place("unknown"), element: file },
    });
    expect(timesAt(place("at", loop), [file])).toEqual([[null]]);
  });

  it("runs the body once for each element when the loop has no name for one", () => {
    const loop = place("loop", null, {
      gives: { kind: "each", over: files, element: null },
    });
    expect(run().of(place("at", loop))).toHaveLength(2);
  });

  it("runs the inner loop's body once for each pair", () => {
    const outer = place("outer name");
    const inner = place("inner name");
    const first = place("first", null, {
      gives: { kind: "each", over: files, element: outer },
    });
    const second = place("second", first, {
      gives: { kind: "each", over: files, element: inner },
    });
    expect(timesAt(place("at", second), [outer, inner])).toEqual([
      ["a.js", "a.js"],
      ["a.js", "b.js"],
      ["b.js", "a.js"],
      ["b.js", "b.js"],
    ]);
  });

  it("gives a callback's name the one value it runs with", () => {
    const listed = place("listed");
    const callback = place("callback", null, {
      gives: { kind: "value", name: listed, value: files },
    });
    const [given] = run().of(place("at", callback));
    expect(given?.get(listed)).toEqual(files.value);
  });

  it("takes a value apart into the names a declaration sets", () => {
    const key = place("key");
    const kind = place("kind");
    const missing = place("missing");
    const entry = place("entry", null, {
      parts: { name: key, kind, missing },
    });
    const pair = place("pair", null, { parts: { 0: key, 1: kind } });
    const loopOver = (element: Place, items: Value[]): Place =>
      place("loop", null, {
        gives: {
          kind: "each",
          over: place("entries", null, { value: sequence(items) }),
          element,
        },
      });
    const fields = record([
      ["name", text("orders")],
      ["kind", text("file")],
    ]);
    expect(
      timesAt(place("at", loopOver(entry, [fields, text("x")])), [
        key,
        kind,
        missing,
      ]),
    ).toEqual([
      ["orders", "file", null],
      [null, null, null],
    ]);
    const items = sequence([text("orders"), text("file")]);
    expect(timesAt(place("at", loopOver(pair, [items])), [key, kind])).toEqual([
      ["orders", "file"],
    ]);
  });

  it("leaves out a time whose condition is false, and keeps one it can't read", () => {
    const wanted = place("wanted");
    const loop = place("loop", null, {
      gives: {
        kind: "each",
        over: place("flags", null, {
          value: sequence([constant(true), constant(false), hole("flag")]),
        }),
        element: wanted,
      },
    });
    const at = place("at", loop, { when: [wanted] });
    expect(
      run()
        .of(at)
        .map((given) => given.get(wanted)),
    ).toEqual([constant(true), hole("flag")]);
  });

  describe("in a function", () => {
    const folder = place("folder");

    interface Call {
      at: Place;
      passes: Place | null;
      isOwn?: boolean;
    }

    function loader(calls: (fn: Place) => Call[]): Place {
      const fn = place("load");
      const gives: NamesGiven<Place> = {
        kind: "calls",
        parameters: [folder],
        calls: calls(fn).map(({ at, passes, isOwn = false }) => ({
          at,
          passes: [passes],
          isOwn,
        })),
      };
      return Object.assign(fn, { gives });
    }

    const passed = (name: string): Place =>
      place(name, null, { value: text(name) });

    it("runs once for each call that passes something else", () => {
      const fn = loader(() => [
        { at: place("first"), passes: passed("routes") },
        { at: place("second"), passes: passed("admin") },
        { at: place("third"), passes: passed("routes") },
      ]);
      expect(timesAt(place("at", fn), [folder])).toEqual([
        ["routes"],
        ["admin"],
      ]);
    });

    it("counts two calls it can't read as one", () => {
      const fn = loader(() => [
        { at: place("first"), passes: place("unknown") },
        { at: place("second"), passes: place("unknown too") },
      ]);
      expect(timesAt(place("at", fn), [folder])).toEqual([[null]]);
    });

    it("runs once when nothing in the file calls it", () => {
      expect(
        timesAt(
          place(
            "at",
            loader(() => []),
          ),
          [folder],
        ),
      ).toEqual([[null]]);
    });

    it("gives undefined for an argument that is left out", () => {
      const fn = loader(() => [{ at: place("first"), passes: null }]);
      const [given] = run().of(place("at", fn));
      expect(given?.get(folder)).toEqual(constant(undefined));
    });

    it("runs again for each call the function makes to itself", () => {
      const child = place("child");
      const fn = loader((own) => {
        const loop = place("loop", own, {
          gives: { kind: "each", over: place("children"), element: child },
        });
        return [
          { at: place("first"), passes: passed("routes") },
          { at: place("again", loop), passes: child, isOwn: true },
        ];
      });
      const children: Record<string, string[]> = {
        routes: ["routes/admin", "routes/shop"],
        "routes/admin": ["routes/admin/users"],
      };
      const times = new TimesRun<Place>(
        scopes,
        (node, given) => {
          if (node.name !== "children") {
            return given.get(node) ?? node.value ?? hole("value");
          }
          const within = literalOf(given.get(folder) ?? hole("value"));
          return sequence((children[within ?? ""] ?? []).map(text));
        },
        testTruthiness,
      );
      expect(
        times
          .of(place("at", fn))
          .map((given) => literalOf(given.get(folder) ?? hole("value"))),
      ).toEqual([
        "routes",
        "routes/admin",
        "routes/shop",
        "routes/admin/users",
      ]);
    });

    it("stops at a function that passes itself something longer each time", () => {
      const again = place("again");
      const fn = loader((own) => [
        { at: place("first"), passes: passed("/a") },
        { at: place("own", own), passes: again, isOwn: true },
      ]);
      const times = new TimesRun<Place>(
        scopes,
        (node, given) =>
          node === again
            ? text(`${literalOf(given.get(folder) ?? hole("value"))}/a`)
            : (node.value ?? hole("value")),
        testTruthiness,
      );
      expect(times.of(place("at", fn))).toEqual([new Map()]);
    });
  });
});

describe("itemsOf", () => {
  it("gives the items of a list whose length is settled, and null for the rest", () => {
    expect(itemsOf(sequence([text("a")]))).toEqual([text("a")]);
    expect(itemsOf(text("a"))).toBeNull();
    const notAlwaysThere: Value = {
      kind: "sequence",
      items: [{ value: text("a"), presence: "optional" }],
    };
    expect(itemsOf(notAlwaysThere)).toBeNull();
  });
});
