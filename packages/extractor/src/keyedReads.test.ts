import { describe, expect, it } from "vitest";

import { keyedReads } from "./keyedReads.js";

import type { KeyedReading } from "./keyedReads.js";
import type { ResponseRead } from "./responseReads.js";

/**
 * A small language that reads a value by key. `get` gives nothing for a
 * missing key, and `need` raises. `body` is the parsed response.
 */
interface Expression {
  readonly id: number;
  readonly kind: keyof typeof WRITTEN;
  /** The name, or the keys with a dot between them. */
  readonly word: string;
  readonly parts: readonly Expression[];
  parent: Expression | null;
}

type Part = Expression | undefined;

const WRITTEN = {
  program: (_word: string, parts: readonly Part[]) =>
    parts.map(textOf).join("; "),
  name: (word: string) => word,
  get: (word: string, [from]: readonly Part[]) => `${textOf(from)}.${word}`,
  need: (word: string, [from]: readonly Part[]) => `${textOf(from)}!${word}`,
  has: (word: string, [from]: readonly Part[]) => `${word} in ${textOf(from)}`,
  set: (word: string, [value]: readonly Part[]) => `${word} = ${textOf(value)}`,
  given: (_word: string, [test, then]: readonly Part[]) =>
    `if ${textOf(test)}: ${textOf(then)}`,
  or: (_word: string, [first, otherwise]: readonly Part[]) =>
    `${textOf(first)} or ${textOf(otherwise)}`,
  attempt: (_word: string, [tried]: readonly Part[]) => `try ${textOf(tried)}`,
};

function textOf(node: Part): string {
  return node === undefined ? "" : WRITTEN[node.kind](node.word, node.parts);
}

let made = 0;
const node =
  (kind: Expression["kind"]) =>
  (word: string, ...parts: Expression[]): Expression => {
    made += 1;
    const one: Expression = { id: made, kind, word, parts, parent: null };
    for (const part of parts) {
      part.parent = one;
    }
    return one;
  };

const name = node("name");
/** A third part is the default, for `get(body, "items", [])`. */
const get = node("get");
const need = node("need");
const has = node("has");
const set = node("set");
const given = node("given");
const or = node("or");
const attempt = node("attempt");
const program = node("program");

const isRead = ({ kind }: Expression): boolean =>
  kind === "get" || kind === "need";

function all(within: Expression): Expression[] {
  return [within, ...within.parts.flatMap(all)];
}

function rootOf(one: Expression): Expression {
  return one.parent === null ? one : rootOf(one.parent);
}

const EXPRESSIONS: ReadonlySet<string> = new Set(["get", "need", "or"]);

/** An adapter can't tell every value it sees, and here that's one called `untold`. */
const toldApart = (value: Expression): Expression | null =>
  value.word === "untold" ? null : value;

/** What the statements before a name may have set it to. One inside an `if` leaves the earlier values possible. */
function valuesOf(one: Expression): Expression[] {
  let values: Expression[] = [];
  for (const statement of rootOf(one).parts) {
    const written = all(statement);
    if (written.includes(one)) {
      break;
    }
    const [value] = written
      .filter(({ kind, word }) => kind === "set" && word === one.word)
      .flatMap(({ parts }) => parts);
    if (value !== undefined) {
      values = [...(statement.kind === "given" ? values : []), value];
    }
  }
  return values;
}

function readingOf(): KeyedReading<Expression> {
  return {
    idOf: ({ id }) => id,
    childrenOf: ({ parts }) => parts,
    isName: ({ kind }) => kind === "name",
    readOff: (one) => (isRead(one) ? (one.parts[0] ?? null) : null),
    around: ({ parent }) =>
      parent !== null && EXPRESSIONS.has(parent.kind) ? parent : null,
    peeled: (one) => one,
    fallbackAt: ({ kind, parts: [first, otherwise] }) => {
      if (otherwise === undefined || first === undefined) {
        return null;
      }
      if (kind === "get") {
        return { first: null, otherwise, alwaysRuns: true };
      }
      return kind === "or" ? { first, otherwise } : null;
    },
    testedBy: () => null,
    throwsWhenMissing: ({ kind }) => kind === "need",
    valuesOf: (one) => valuesOf(one).map((value) => toldApart(value)),
    nameKey: (one) =>
      one.word === "unkeyed"
        ? null
        : [one.word, ...valuesOf(one).map(({ id }) => id)].join(" "),
    membersRead: ({ word }) => word.split(".").length,
    nullSafeSteps: ({ word }, path) => {
      const read = word.split(".").length;
      return new Set(
        [...path.keys()].filter((step) => step > path.length - read),
      );
    },
    membersCaught: ({ kind, parent }) =>
      kind === "need" && parent?.kind === "attempt" ? 1 : 0,
    testsBefore: (one) => {
      const { parent } = one;
      if (parent === null) {
        return [];
      }
      const [test] = parent.parts;
      const passed =
        parent.kind === "given" && test !== undefined && test !== one
          ? [{ test, outcome: true }]
          : [];
      return [...passed, ...readingOf().testsBefore(parent)];
    },
    rulesOut: ({ test }, value, what) => {
      const [container] = test.parts;
      return test.kind === "has" && container !== undefined
        ? what === "missing" && value.isKeyOf(test.word, container)
        : value.matches(test);
    },
    isAbout: (test, value) => value.matches(test),
    asksOnly: (test, value) => {
      const [container] = test.parts;
      return test.kind === "has" && container !== undefined
        ? value.isKeyOf(test.word, container)
        : value.matches(test);
    },
    askedBy: (one) =>
      one.parent?.kind === "given" && one.parent.parts[0] === one ? one : null,
    throwsWithout: () => false,
    isInside: (one, other) => all(other).includes(one),
    textOf,
  };
}

/** Where the adapter's walk puts an expression: a name goes back through what it was set to. */
function placesOf(one: Expression): string[][] {
  if (one.word === "body") {
    return [["json"]];
  }

  if (one.kind === "name") {
    const each = valuesOf(one).map(placesOf);
    return each.some((places) => places.length === 0) ? [] : each.flat();
  }
  const [from] = one.parts;
  const before = isRead(one) && from !== undefined ? placesOf(from) : [];
  return before.map((place) => [...place, ...one.word.split(".")]);
}

/** Every read of these statements by its text, with where each one goes. */
function readsOf(
  statements: Expression[],
  places: (one: Expression) => string[][] = placesOf,
) {
  const within = program("", ...statements);
  const placed = all(within)
    .map((one) => ({ node: one, paths: isRead(one) ? places(one) : [] }))
    .filter(({ paths }) => paths.length > 0);
  return keyedReads(within, { placed, placesOf }, readingOf());
}

/** The read of each expression, by its text. A name counts where it's used. */
function byText(statements: Expression[]): Record<string, ResponseRead> {
  return Object.fromEntries(
    readsOf(statements).map((one) => [textOf(one.node), one.read]),
  );
}

const steps = (...some: number[]) => new Set(some);
const body = () => name("body");

describe("keyedReads", () => {
  it("needs a key that is read with nothing around it", () => {
    expect(byText([get("error", body())])).toEqual({
      "body.error": {
        path: ["json", "error"],
        whenMissing: null,
        shownAt: steps(),
        nullSafeAt: steps(),
      },
    });
  });

  it("asks the adapter which steps of a read are null-safe", () => {
    const { "body.error.message": read } = byText([
      get("error.message", body()),
    ]);
    expect(read?.path).toEqual(["json", "error", "message"]);
    expect(read?.nullSafeAt).toEqual(steps(2));
  });

  describe("a name that a read was given to", () => {
    it("leaves what happens without the value to the uses of the name", () => {
      const reads = byText([
        set("error", get("error", body())),
        given("", name("error"), get("message", name("error"))),
      ]);
      expect(reads["body.error"]?.whenMissing).toEqual({ is: "named" });
      expect(reads.error).toMatchObject({
        path: ["json", "error"],
        readElsewhere: 2,
        whenMissing: { is: "tested" },
      });
      expect(reads["error.message"]).toMatchObject({
        path: ["json", "error", "message"],
        shownAt: steps(1),
      });
    });

    it("counts a default behind the name", () => {
      const reads = byText([
        set("message", get("message", body())),
        or("", name("message"), name("other")),
      ]);
      expect(reads.message?.whenMissing).toMatchObject({
        is: "another",
        among: 2,
      });
    });

    it("adds no use of a name that has another value by then, or of one it never saw set", () => {
      const reads = byText([
        set("error", get("error", body())),
        set("error", name("other")),
        name("error"),
      ]);
      expect(Object.keys(reads)).toEqual(["body.error"]);
    });

    it("needs the field where a use may have the read's value or another one", () => {
      const other = given("", name("flag"), set("error", name("untold")));
      const reads = byText([
        set("error", get("error", body())),
        given("", name("error"), name("log")),
        other,
        name("error"),
      ]);
      expect(reads.error?.whenMissing).toEqual({ is: "tested" });
      expect(reads["body.error"]?.whenMissing).toBeNull();
    });

    it("adds no use after a read that raises or has a default, since the name then has a value", () => {
      expect(
        Object.keys(
          byText([
            set("error", need("error", body())),
            set("items", get("items", body(), name("empty"))),
            name("error"),
            name("items"),
          ]),
        ),
      ).toEqual(["body!error", "body.items"]);
    });
  });

  it("takes a key whose error a handler catches for one that is tested", () => {
    const reads = byText([attempt("", need("error", body()))]);
    expect(reads["body!error"]).toEqual({
      path: ["json", "error"],
      whenMissing: { is: "tested" },
      shownAt: steps(1),
      nullSafeAt: steps(),
    });
  });

  it("reads the names that a default falls back to", () => {
    const reads = byText([or("", get("items", body()), body())]);
    expect(reads["body.items"]?.whenMissing).toMatchObject({ among: 2 });
    expect(reads.body).toMatchObject({
      path: ["json"],
      whenMissing: reads["body.items"]?.whenMissing,
    });
  });

  describe("a test in front of a read", () => {
    const shownAfter = (test: Expression, ...before: Expression[]) => {
      const reads = byText([
        ...before,
        given("", test, get("message", need("error", body()))),
      ]);
      return reads["body!error.message"]?.shownAt;
    };

    it("may read the key itself, ask for it, or use a name for the value", () => {
      expect(shownAfter(get("error", body()))).toEqual(steps(1));
      expect(shownAfter(has("error", body()), get("id", body()))).toEqual(
        steps(1),
      );
      expect(
        shownAfter(name("error"), set("error", get("error", body()))),
      ).toEqual(steps(1));
    });

    it("may go through a few names, and no more", () => {
      const through = (...names: string[]) =>
        names.map((one, at) =>
          set(one, at === 0 ? get("error", body()) : name(names[at - 1] ?? "")),
        );
      expect(shownAfter(name("b"), ...through("a", "b"))).toEqual(steps(1));
      const far = ["a", "b", "c", "d", "e"];
      expect(shownAfter(name("e"), ...through(...far))).toEqual(steps());
    });

    it("says nothing when it is about another field or another value", () => {
      expect(shownAfter(get("message", body()))).toEqual(steps());
      expect(shownAfter(name("options"))).toEqual(steps());
      expect(shownAfter(has("error", name("options")))).toEqual(steps());
    });

    it("may use a name that the adapter places at one value, and not at two", () => {
      const shownThrough = (...places: string[][]) => {
        const read = get("message", get("error", body()));
        const offName = new Map(
          places.map((path) => [get("code", name("one")), [path]]),
        );
        const found = readsOf(
          [...offName.keys(), given("", has("error", name("one")), read)],
          (one) => offName.get(one) ?? placesOf(one),
        );
        return found.find((one) => one.node === read)?.read.shownAt;
      };
      const inBody = ["json", "code"];
      expect(shownThrough(inBody, inBody)).toEqual(steps(1));
      expect(shownThrough(inBody, ["json", "data", "code"])).toEqual(steps());
    });

    it("is about the value a name has there, and not about one it gets later", () => {
      const nameOf = (one: string) => get("name", name(one));
      const reads = readsOf([
        set("user", get("user", body())),
        given("", name("user"), nameOf("user")),
        set("user", get("owner", body())),
        nameOf("user"),
      ]);
      const [before, after] = reads.filter(
        (one) => textOf(one.node) === "user.name",
      );
      expect(before?.read).toMatchObject({
        path: ["json", "user", "name"],
        shownAt: steps(1),
      });
      expect(after?.read).toMatchObject({
        path: ["json", "owner", "name"],
        shownAt: steps(),
      });
    });

    it("covers a value that can be at two places, when it's the same one", () => {
      const mayBeUnwrapped = [
        set("data", body()),
        given("", name("flag"), set("data", get("data", body()))),
      ];
      const reads = readsOf([
        ...mayBeUnwrapped,
        given("", get("error", name("data")), get("error", name("data"))),
        set("copy", name("data")),
        given("", name("copy"), get("id", name("data"))),
      ]);
      const of = (text: string) =>
        reads
          .filter((one) => textOf(one.node) === text)
          .map(({ read }) => read);
      expect(of("data.error").map(({ path }) => path.join("."))).toEqual([
        "json.error",
        "json.data.error",
        "json.error",
        "json.data.error",
      ]);
      expect(of("data.error").map(({ whenMissing }) => whenMissing)).toEqual(
        Array(4).fill({ is: "tested" }),
      );
      expect(of("data.id")).toMatchObject([
        { path: ["json", "id"], shownAt: steps() },
        { path: ["json", "data", "id"], shownAt: steps(1) },
      ]);
    });

    it("counts for a read off a name with no key, since the adapter places it", () => {
      const reads = byText([
        set("unkeyed", get("error", body())),
        given("", get("error", body()), get("message", name("unkeyed"))),
      ]);
      expect(reads["unkeyed.message"]?.shownAt).toEqual(steps(1));
    });
  });

  describe("a guard", () => {
    const guardOf = (guard: Expression) => {
      const [read] = readsOf([get("message", get("error", body())), guard]);
      return read?.readGuard(guard);
    };

    it("is read when it only asks about the field, or a value on the way to it", () => {
      expect(guardOf(get("error", body()))).toEqual({
        type: "opaque",
        sourceText: "body.error",
        reason: "complexExpression",
      });
      expect(guardOf(has("error", body()))).toMatchObject({
        sourceText: "error in body",
      });
    });

    it("isn't when it asks about the body or anything else", () => {
      expect(guardOf(body())).toBeNull();
      expect(guardOf(get("detail", body()))).toBeNull();
      expect(guardOf(has("error", name("options")))).toBeNull();
    });
  });
});
