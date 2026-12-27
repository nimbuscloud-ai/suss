import { describe, expect, it, vi } from "vitest";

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

import type { GivenValues, NamesGiven, ScopesOf } from "./timesRun.js";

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
  /** For what a parameter has, with more text after it. */
  readonly longerThan?: { readonly parameter: Place; readonly more: string };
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

function readPlace(node: Place, given: GivenValues<Place>): Value {
  if (node.longerThan === undefined) {
    return given.get(node) ?? node.value ?? hole("value");
  }
  const { parameter, more } = node.longerThan;
  const before = literalOf(given.get(parameter) ?? hole("value"));
  return before === null ? hole("value") : text(`${before}${more}`);
}

const run = (language = scopes): TimesRun<Place> =>
  new TimesRun(language, readPlace, testTruthiness);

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

  it("sets each place that reads the name, also in a body that sets none itself", () => {
    const file = place("file");
    const read = place("file in the body");
    const loop = place("loop", null, {
      gives: { kind: "each", over: files, element: file },
    });
    const times = run({
      ...scopes,
      readsOf: (name) => (name === file ? [read] : []),
    }).ofBody(place("body", loop));
    expect(
      times.map((given) => literalOf(given.get(read) ?? hole("value"))),
    ).toEqual(["a.js", "b.js"]);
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

  it("leaves out a time in which every condition on the way to a return holds", () => {
    const flag = (name: string, value?: Value): Place =>
      place(name, null, value === undefined ? {} : { value });
    const [yes, no, unread] = [
      flag("yes", constant(true)),
      flag("no", constant(false)),
      flag("unread"),
    ];
    const fn = place("fn");
    const runsAfter = (...when: readonly Place[]): boolean => {
      const notAll = when.map((condition) => ({ condition, comesOut: true }));
      const times = run({ ...scopes, conditionsBefore: () => [{ notAll }] });
      return times.of(place("at", fn)).length > 0;
    };
    expect(runsAfter(yes, yes)).toBe(false);
    expect(runsAfter(yes, no)).toBe(true);
    expect(runsAfter(yes, unread)).toBe(true);
  });

  it("leaves a field unread when only some paths wrote it", () => {
    const option = place("option");
    const callback = place("callback", null, {
      gives: {
        kind: "value",
        name: place("options", null, { parts: { writable: option } }),
        value: place("passed", null, {
          value: {
            kind: "record",
            open: false,
            fields: new Map([
              ["writable", { value: constant(true), presence: "optional" }],
            ]),
          },
        }),
      },
    });
    const [given] = run().of(place("at", callback));
    expect(given?.get(option)).toEqual(hole("value"));
  });

  describe("in a function", () => {
    const folder = place("folder");

    interface Call {
      at: Place;
      passes: Place | null;
    }

    function called(fn: Place, parameter: Place, calls: Call[]): Place {
      const gives: NamesGiven<Place> = {
        kind: "calls",
        parameters: [parameter],
        calls: calls.map(({ at, passes }) => ({ at, passes: [passes] })),
      };
      return Object.assign(fn, { gives });
    }

    function loader(calls: (fn: Place) => Call[]): Place {
      const fn = place("load");
      return called(fn, folder, calls(fn));
    }

    const passed = (name: string): Place =>
      place(name, null, { value: text(name) });

    /** A name with something longer than the parameter has. */
    const longer = (name: string, parameter: Place, more: string): Place =>
      place(name, null, { longerThan: { parameter, more } });

    const textIn = (given: GivenValues<Place>, name: Place): string | null =>
      literalOf(given.get(name) ?? hole("value"));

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
          { at: place("again", loop), passes: child },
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
          const within = textIn(given, folder);
          return sequence((children[within ?? ""] ?? []).map(text));
        },
        testTruthiness,
      );
      expect(
        times.of(place("at", fn)).map((given) => textIn(given, folder)),
      ).toEqual([
        "routes",
        "routes/admin",
        "routes/shop",
        "routes/admin/users",
      ]);
    });

    it("runs a function once, with its names unread, when it passes itself something longer every time", () => {
      const fn = loader((own) => [
        { at: place("first"), passes: passed("/a") },
        { at: place("own", own), passes: longer("again", folder, "/a") },
      ]);
      expect(run().of(place("at", fn))).toEqual([new Map()]);
    });

    it("does the same when the calls double every time", () => {
      const fn = loader((own) => [
        { at: place("first"), passes: passed("/a") },
        { at: place("left", own), passes: longer("to left", folder, "/l") },
        { at: place("right", own), passes: longer("to right", folder, "/r") },
      ]);
      expect(run().of(place("at", fn))).toEqual([new Map()]);
    });

    it("keeps what a function that never ends passes to others", () => {
      const attempt = place("attempt");
      const start = place("start");
      called(start, attempt, [
        { at: place("first"), passes: passed("1") },
        { at: place("retry", start), passes: longer("next", attempt, "1") },
      ]);
      const fn = loader(() => [
        { at: place("loads", start), passes: passed("routes") },
      ]);
      expect(timesAt(place("at", fn), [folder, attempt])).toEqual([
        ["routes", null],
      ]);
    });

    describe("that calls another one back", () => {
      const walked = place("walked");
      const visited = place("visited");

      function walkAndVisit(outside: Call[]): { walk: Place; visit: Place } {
        const walk = place("walk");
        const visit = place("visit");
        called(walk, walked, [
          ...outside,
          { at: place("back", visit), passes: visited },
        ]);
        called(visit, visited, [{ at: place("down", walk), passes: walked }]);
        return { walk, visit };
      }

      it("runs both once for each call from outside", () => {
        const { walk, visit } = walkAndVisit([
          { at: place("first"), passes: passed("routes") },
          { at: place("second"), passes: passed("admin") },
        ]);
        const times = run();
        const textsAt = (at: Place, name: Place): (string | null)[] =>
          times.of(at).map((given) => textIn(given, name));
        expect(textsAt(place("in visit", visit), visited)).toEqual([
          "routes",
          "admin",
        ]);
        expect(textsAt(place("in walk", walk), walked)).toEqual([
          "routes",
          "admin",
        ]);
      });

      it("runs both once, with the names unread, when nothing outside calls them", () => {
        const { walk, visit } = walkAndVisit([]);
        expect(timesAt(place("in walk", walk), [walked])).toEqual([[null]]);
        expect(timesAt(place("in visit", visit), [visited])).toEqual([[null]]);
      });
    });

    it("runs a loop again that the function it's in calls that function from", () => {
      const each = place("each");
      const fn = place("walk in a loop");
      const loop = place("loop in walk", fn, {
        gives: { kind: "each", over: files, element: each },
      });
      called(fn, folder, [
        { at: place("first"), passes: passed("routes") },
        { at: place("in loop", loop), passes: each },
      ]);
      expect(timesAt(place("at", loop), [folder, each])).toEqual([
        ["routes", "a.js"],
        ["routes", "b.js"],
        ["a.js", "a.js"],
        ["a.js", "b.js"],
        ["b.js", "a.js"],
        ["b.js", "b.js"],
      ]);
    });

    it("runs a function once whose only call never runs", () => {
      const start = place("start");
      called(start, place("nothing"), [
        {
          at: place("dead", null, {
            when: [place("false", null, { value: constant(false) })],
          }),
          passes: null,
        },
      ]);
      const fn = loader(() => [
        { at: place("loads", start), passes: passed("routes") },
      ]);
      expect(timesAt(place("at", fn), [folder])).toEqual([["routes"]]);
    });

    it("gives a function in a loop the calls of the same time only", () => {
      const file = place("file");
      const loop = place("loop", null, {
        gives: { kind: "each", over: files, element: file },
      });
      const add = place("add", loop);
      called(add, folder, [{ at: place("adds", loop), passes: file }]);
      expect(timesAt(place("at", add), [file, folder])).toEqual([
        ["a.js", "a.js"],
        ["b.js", "b.js"],
      ]);
    });

    it("reads at most 10,000 values, and gives the calls after that as one it can't read", () => {
      const many = place("many", null, {
        value: sequence(
          Array.from({ length: 12_000 }, (_, at) => constant(at)),
        ),
      });
      const number = place("number");
      const loop = place("loop", null, {
        gives: { kind: "each", over: many, element: number },
      });
      const fn = loader(() => [{ at: place("adds", loop), passes: number }]);
      const times = run().of(place("at", fn));
      expect(times).toHaveLength(10_000);
      expect(times.at(0)?.get(folder)).toEqual(constant(0));
      expect(times.at(-1)?.get(folder)).toEqual(hole("value"));
    });

    it("gives up together on functions that all call each other with something longer", () => {
      const functions = Array.from({ length: 20 }, (_, at) =>
        place(`function ${at}`),
      );
      const name = (at: number): Place => place(`name ${at}`);
      const names = functions.map((_, at) => name(at));
      functions.forEach((fn, to) => {
        called(fn, names[to] ?? folder, [
          { at: place(`first ${to}`), passes: passed("/a") },
          ...functions.map((from, at) => ({
            at: place(`call from ${at} to ${to}`, from),
            passes: longer(`longer ${at} ${to}`, names[at] ?? folder, `/${to}`),
          })),
        ]);
      });
      const read = vi.fn(readPlace);
      const times = new TimesRun<Place>(scopes, read, testTruthiness);
      for (const fn of functions) {
        expect(times.of(place("at", fn))).toEqual([new Map()]);
      }
      expect(read.mock.calls.length).toBeLessThan(11_000);
    });

    it("reads each value once per time, however many rounds it takes", () => {
      const attempt = place("attempt");
      const start = place("start");
      called(start, attempt, [
        { at: place("first"), passes: passed("1") },
        { at: place("retry", start), passes: longer("next", attempt, "1") },
      ]);
      const read = vi.fn(readPlace);
      new TimesRun<Place>(scopes, read, testTruthiness).of(place("at", start));
      expect(read.mock.calls.length).toBeLessThan(110);
    });

    it("runs once at the end of a very long chain of functions", () => {
      let caller: Place | null = null;
      for (let at = 0; at < 3000; at += 1) {
        const next: Place = place(`step ${at}`);
        called(next, place(`name ${at}`), [
          { at: place(`call ${at}`, caller), passes: passed("routes") },
        ]);
        caller = next;
      }
      expect(run().of(place("at", caller))).toHaveLength(1);
    });
  });

  it("runs the body once when loops inside each other run too often", () => {
    const many = place("many", null, {
      value: sequence(Array.from({ length: 200 }, (_, at) => constant(at))),
    });
    const loop = (name: string, scope: Place | null): Place =>
      place(name, scope, {
        gives: { kind: "each", over: many, element: place(`${name} name`) },
      });
    const inner = loop("inner", loop("outer", null));
    expect(run().of(place("at", inner))).toEqual([new Map()]);
  });

  it("gives an unread element for each entry of a list whose entries it can't read", () => {
    const entry = place("entry");
    const loop = place("loop", null, {
      gives: {
        kind: "each",
        over: place("entries", null, {
          value: sequence([hole("one"), hole("other")]),
        }),
        element: entry,
      },
    });
    expect(timesAt(place("at", loop), [entry])).toEqual([[null], [null]]);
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
