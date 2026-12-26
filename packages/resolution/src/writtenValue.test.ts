import { describe, expect, it, vi } from "vitest";

import { Database } from "@suss/datalog";

import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import { askResolution } from "./program.js";
import {
  answersFromTestsLeftOut,
  evaluatedValueOf,
  fallbackAroundOne,
  writtenStepOf,
  writtenValueOf,
  writtenValuesByKey,
  writtenValuesOf,
} from "./writtenValue.js";

describe("the expression a key was written as", () => {
  it("returns the one expression a key is written as", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    const asked: string[][] = [];
    expect(
      writtenValueOf(db, "f.py:1-5", (keys) => asked.push([...keys])),
    ).toBe("f.py:7-12");
    expect(asked).toEqual([]);
  });

  it("returns null for a key the rules never settled", () => {
    const db = new Database();
    expect(writtenValueOf(db, "f.py:1-5", () => {})).toBeNull();
  });

  it("asks about a call and returns what the callee returns", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("call", ["f.py:7-12", "f.py:20-30"]);
    const asked: string[][] = [];
    const answer = writtenValueOf(db, "f.py:1-5", (keys) => {
      asked.push([...keys]);
      db.add("wantedIsWrittenAs", ["f.py:7-12", "f.py:40-44"]);
    });
    expect(asked).toEqual([["f.py:7-12"]]);
    expect(answer).toBe("f.py:40-44");
  });

  it("keeps the call when asking about it settles nothing", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("call", ["f.py:7-12", "f.py:20-30"]);
    expect(writtenValueOf(db, "f.py:1-5", () => {})).toBe("f.py:7-12");
  });

  describe("a call to a function with two returns", () => {
    /** A call whose function returns `f.py:40-41` and `f.py:50-55`, the first read as itself. */
    function twoReturns(settled: readonly string[]): string | null {
      const db = new Database();
      db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
      db.add("call", ["f.py:7-12", "f.py:20-30"]);
      return writtenValueOf(db, "f.py:1-5", () => {
        db.add("wantedIsWrittenAs", ["f.py:7-12", "f.py:40-41"]);
        db.add("wantedResultReturn", ["f.py:7-12", "f.py:40-41"]);
        db.add("wantedResultReturn", ["f.py:7-12", "f.py:50-55"]);
        for (const ret of settled) {
          db.add("wantedSettledReturn", ["f.py:7-12", ret]);
        }
      });
    }

    it("keeps the call when one return settles on nothing", () => {
      expect(twoReturns(["f.py:40-41"])).toBe("f.py:7-12");
    });

    it("takes the answer when every return settles", () => {
      expect(twoReturns(["f.py:40-41", "f.py:50-55"])).toBe("f.py:40-41");
    });
  });

  it("gives back nothing for a key written two ways", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:14-19"]);
    expect(writtenValueOf(db, "f.py:1-5", () => {})).toBeNull();
  });
});

describe("a production value a test also passes", () => {
  const isTestFile = (file: string): boolean => file.startsWith("test_");
  const read = (db: Database, key: string): string | null =>
    writtenValueOf(
      db,
      key,
      () => {},
      undefined,
      answersFromTestsLeftOut(key, isTestFile),
    );

  it("takes the production caller's value and leaves the test's out", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["app.py:1-5", "main.py:7-12"]);
    db.add("wantedIsWrittenAs", ["app.py:1-5", "test_app.py:3-9"]);
    expect(read(db, "app.py:1-5")).toBe("main.py:7-12");
  });

  it("settles on nothing when only a test passes one", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["app.py:1-5", "test_app.py:3-9"]);
    expect(read(db, "app.py:1-5")).toBeNull();
  });

  it("lets a test's own value come from the test", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["test_app.py:1-5", "test_app.py:3-9"]);
    expect(read(db, "test_app.py:1-5")).toBe("test_app.py:3-9");
  });

  it("keeps an answer that is not a node", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["app.py:1-5", "os.environ"]);
    expect(read(db, "app.py:1-5")).toBe("os.environ");
  });
});

describe("a value written as a fallback", () => {
  /** `name = a or b`, with the fallback at 7-19 and its branches at 7-12 and 16-19. */
  function fallbackFacts(): Database {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:16-19"]);
    db.add("wantedFallbackBehind", ["f.py:1-5", "f.py:7-19"]);
    return db;
  }

  function askAboutFallback(db: Database): (keys: readonly string[]) => void {
    return (keys) => {
      if (keys.includes("f.py:7-19")) {
        db.add("wantedIsWrittenAs", ["f.py:7-19", "f.py:7-12"]);
        db.add("wantedIsWrittenAs", ["f.py:7-19", "f.py:16-19"]);
      }
    };
  }

  it("is read as the fallback when every expression came through it", () => {
    const db = fallbackFacts();
    expect(writtenValueOf(db, "f.py:1-5", askAboutFallback(db))).toBe(
      "f.py:7-19",
    );
  });

  it("still lists both branches for a caller that wants every expression", () => {
    const db = fallbackFacts();
    expect(writtenValuesOf(db, "f.py:1-5", askAboutFallback(db))).toEqual([
      "f.py:7-12",
      "f.py:16-19",
    ]);
  });

  it("is not read as the fallback when another write adds an expression", () => {
    const db = fallbackFacts();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:30-34"]);
    expect(writtenValueOf(db, "f.py:1-5", askAboutFallback(db))).toBeNull();
  });

  it("is read as the outer of two fallbacks, one inside the other", () => {
    const db = fallbackFacts();
    db.add("wantedFallbackBehind", ["f.py:1-5", "f.py:0-30"]);
    const ask = askAboutFallback(db);
    const answer = writtenValueOf(db, "f.py:1-5", (keys) => {
      ask(keys);
      db.add("wantedIsWrittenAs", ["f.py:0-30", "f.py:7-12"]);
      db.add("wantedIsWrittenAs", ["f.py:0-30", "f.py:16-19"]);
      db.add("wantedFallbackBehind", ["f.py:0-30", "f.py:7-19"]);
    });
    expect(answer).toBe("f.py:0-30");
  });
});

describe("a fallback whose first branch came to nothing", () => {
  /** `name = a or b`, where nothing says what `a` at 7-12 is, so `b` at 16-19 is the one expression. */
  function oneBranchFacts(): Database {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:16-19"]);
    db.add("wantedFallbackBehind", ["f.py:1-5", "f.py:7-19"]);
    return db;
  }

  function askAboutFallback(db: Database): (keys: readonly string[]) => void {
    return (keys) => {
      if (keys.includes("f.py:7-19")) {
        db.add("wantedIsWrittenAs", ["f.py:7-19", "f.py:16-19"]);
      }
    };
  }

  it("is written as the branch that resolved, for a reader of the written expression", () => {
    const db = oneBranchFacts();
    expect(writtenValueOf(db, "f.py:1-5", askAboutFallback(db))).toBe(
      "f.py:16-19",
    );
  });

  it("is read whole by a value reader, so its own fallback takes the default", () => {
    const db = oneBranchFacts();
    expect(fallbackAroundOne(db, "f.py:1-5", askAboutFallback(db))).toBe(
      "f.py:7-19",
    );
  });

  it("is not read whole when the one expression came through no fallback", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:16-19"]);
    expect(fallbackAroundOne(db, "f.py:1-5", () => undefined)).toBeNull();
  });

  it("is not read whole when the fallback was written as something else too", () => {
    const db = oneBranchFacts();
    const answer = fallbackAroundOne(db, "f.py:1-5", (keys) => {
      askAboutFallback(db)(keys);
      db.add("wantedIsWrittenAs", ["f.py:7-19", "f.py:30-34"]);
    });
    expect(answer).toBeNull();
  });
});

describe("every expression a key was written as", () => {
  it("lists both expressions a key written two ways settles on", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:14-19"]);
    expect(writtenValuesOf(db, "f.py:1-5", () => {})).toEqual([
      "f.py:7-12",
      "f.py:14-19",
    ]);
  });

  it("gives back an empty list for a key the rules never settled", () => {
    const db = new Database();
    expect(writtenValuesOf(db, "f.py:1-5", () => {})).toEqual([]);
  });

  it("asks about every answer that is a call and takes what each returns", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:7-12"]);
    db.add("wantedIsWrittenAs", ["f.py:1-5", "f.py:14-19"]);
    db.add("call", ["f.py:7-12", "f.py:20-30"]);
    db.add("call", ["f.py:14-19", "f.py:31-40"]);
    const asked: string[][] = [];
    const answers = writtenValuesOf(db, "f.py:1-5", (keys) => {
      asked.push([...keys]);
      db.add("wantedIsWrittenAs", ["f.py:7-12", "f.py:50-54"]);
    });
    expect(asked).toEqual([["f.py:7-12", "f.py:14-19"]]);
    expect(answers).toEqual(["f.py:50-54", "f.py:14-19"]);
  });

  it("lists what each write put in a name the rules settled on nothing", () => {
    const db = new Database();
    db.add("mayHold", ["f.py#router", "f.py:7-12"]);
    db.add("mayHold", ["f.py#router", "f.py:14-19"]);
    expect(writtenValuesOf(db, "f.py#router", () => {})).toEqual([
      "f.py:7-12",
      "f.py:14-19",
    ]);
  });

  it("keeps what the rules settled over what the writes put there", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py#router", "f.py:7-12"]);
    db.add("mayHold", ["f.py#router", "f.py:14-19"]);
    expect(writtenValuesOf(db, "f.py#router", () => {})).toEqual(["f.py:7-12"]);
  });

  it("lists nothing when one of the writes stated no value at all", () => {
    const db = new Database();
    db.add("mayHold", ["f.py#router", "f.py:7-12"]);
    db.add("mayHold", ["f.py#router", "f.py:14-19"]);
    db.add("writesUnstated", ["f.py#router"]);
    expect(writtenValuesOf(db, "f.py#router", () => {})).toEqual([]);
  });

  it("lists nothing for a lone write the policy already declined", () => {
    const db = new Database();
    db.add("mayHold", ["f.py#router", "f.py:7-12"]);
    expect(writtenValuesOf(db, "f.py#router", () => {})).toEqual([]);
  });

  it("gives back nothing from the one-answer form when the writes disagree", () => {
    const db = new Database();
    db.add("mayHold", ["f.py#router", "f.py:7-12"]);
    db.add("mayHold", ["f.py#router", "f.py:14-19"]);
    expect(writtenValueOf(db, "f.py#router", () => {})).toBeNull();
  });
});

describe("the expression each of a batch of keys was written as", () => {
  it("asks once for every call in the batch", () => {
    const db = new Database();
    db.add("wantedSubjectWritten", ["f.py#app", "f.py:7-12"]);
    db.add("wantedSubjectWritten", ["f.py#api", "f.py:14-19"]);
    db.add("call", ["f.py:7-12", "f.py:20-30"]);
    db.add("call", ["f.py:14-19", "f.py:31-40"]);
    const asked: string[][] = [];
    const answers = writtenValuesByKey(
      db,
      ["f.py#app", "f.py#api"],
      (keys) => {
        asked.push([...keys]);
        db.add("wantedSubjectWritten", ["f.py:7-12", "f.py:50-54"]);
      },
      "wantedSubjectWritten",
    );

    expect(asked).toEqual([["f.py:7-12", "f.py:14-19"]]);
    expect([...answers]).toEqual([
      ["f.py#app", "f.py:50-54"],
      ["f.py#api", "f.py:14-19"],
    ]);
  });

  it("leaves out a key written two ways", () => {
    const db = new Database();
    db.add("wantedIsWrittenAs", ["f.py#app", "f.py:7-12"]);
    db.add("wantedIsWrittenAs", ["f.py#app", "f.py:14-19"]);
    db.add("wantedIsWrittenAs", ["f.py#api", "f.py:21-26"]);
    expect([
      ...writtenValuesByKey(db, ["f.py#app", "f.py#api"], () => {}),
    ]).toEqual([["f.py#api", "f.py:21-26"]]);
  });
});

describe("a function that returns another function's call", () => {
  /** The functions of a program, each with what it returns: `name()` for a call, `a || b` for a fallback, and anything else is a literal, or a name nothing writes when it starts with `request`. */
  function program(
    functions: Readonly<Record<string, readonly string[]>>,
  ): Database {
    const db = new Database();
    const state = (value: string): void => {
      const [first, second] = value.split(" || ");
      if (first !== undefined && second !== undefined) {
        for (const branch of [first, second]) {
          state(branch);
          db.add("fallbackBranch", [value, branch]);
        }
        return;
      }

      const callee = /^(\w+)\(.*\)$/.exec(value)?.[1];
      if (callee !== undefined) {
        db.add("call", [value, `${value}#callee`]);
        db.add("binds", [`${value}#callee`, callee]);
      }

      if (!value.startsWith("request")) {
        db.add("writtenValue", [value]);
      }
    };
    for (const [name, returned] of Object.entries(functions)) {
      db.add("func", [name]);
      for (const value of returned) {
        db.add("returnsValue", [name, value]);
        state(value);
      }
      state(`${name}()`);
      db.add("binds", [`${name}#made`, `${name}()`]);
    }
    stateCallsOutsideTests(db);
    return db;
  }

  /** What `read` gives for a call to `name`, and for a name set to that call. */
  function both(
    functions: Readonly<Record<string, readonly string[]>>,
    name: string,
    read: typeof writtenValueOf | typeof writtenStepOf = writtenValueOf,
  ): { call: string | null; name: string | null } {
    const db = program(functions);
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    const of = (key: string): string | null => {
      ask([key]);
      return read(db, key, ask);
    };
    return { call: of(`${name}()`), name: of(`${name}#made`) };
  }

  const FOUR = {
    build: ["lit"],
    second: ["build(2)"],
    third: ["second(3)"],
    fourth: ["third(4)"],
  };

  it("is written as what the last function returns, however many there are", () => {
    for (const name of Object.keys(FOUR)) {
      expect(both(FOUR, name)).toEqual({ call: "lit", name: "lit" });
    }
  });

  it("is one call further on for a reader that needs the call", () => {
    expect(both(FOUR, "fourth", writtenStepOf)).toEqual({
      call: "third(4)",
      name: "fourth()",
    });
    expect(both(FOUR, "build", writtenStepOf)).toEqual({
      call: "lit",
      name: "build()",
    });
  });

  it("ends at a library's call", () => {
    const functions = { build: ["library(1)"], second: ["build(2)"] };
    expect(both(functions, "second")).toEqual({
      call: "library(1)",
      name: "library(1)",
    });
  });

  it("stays the call when another return gives something else", () => {
    const functions = {
      build: ["lit"],
      second: ["build(2)", "other"],
      third: ["second(3)"],
    };
    expect(both(functions, "second")).toEqual({
      call: null,
      name: "second()",
    });
    expect(both(functions, "third")).toEqual({
      call: "second(3)",
      name: "third()",
    });
  });

  it("stays the call when nothing says what another return is", () => {
    const functions = {
      build: ["lit", "request.body"],
      second: ["build(2)"],
    };
    expect(both(functions, "second")).toEqual({
      call: null,
      name: "second()",
    });
  });

  it("is one value when both returns make the same call", () => {
    const functions = {
      build: ["lit"],
      second: ["build(2)", "build(3)"],
    };
    expect(both(functions, "second")).toEqual({ call: "lit", name: "lit" });
  });

  it("is what a function that calls itself returns in the end", () => {
    const functions = { again: ["again(1)", "lit"] };
    expect(both(functions, "again")).toEqual({ call: "lit", name: "lit" });
  });

  it("stays one of the calls for two functions that only return each other", () => {
    const functions = { ping: ["pong(1)"], pong: ["ping(1)"] };
    expect(both(functions, "ping").name).toMatch(/^p[io]ng\(1?\)$/);
  });

  it("leaves a fallback in the last function to the call that reads it", () => {
    const functions = {
      build: ["request.host || lit"],
      second: ["build(2)"],
    };
    const db = program(functions);
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    const evaluated = (key: string): string | null => {
      ask([key]);
      return evaluatedValueOf(db, key, ask);
    };
    expect(evaluated("second#made")).toBe("second()");
    expect(evaluated("second()")).toBe("build(2)");
    expect(evaluated("build(2)")).toBe("request.host || lit");
  });
});

describe("a helper that returns its argument, called as `x = f(x)`", () => {
  type Reader = (
    db: Database,
    key: string,
    ask: (keys: readonly string[]) => void,
  ) => unknown;

  /** The callers of `f`, each of which starts with an object of its own unless `object` says which one. */
  function callers(
    count: number,
    object = (i: number) => `object${i}`,
  ): (readonly [string, readonly string[]])[][] {
    return Array.from({ length: count }, (_, i) => [
      ["writtenValue", [object(i)]],
      ["writtenValue", [`call${i}`]],
      ["call", [`call${i}`, `callee${i}`]],
      ["binds", [`callee${i}`, "f"]],
      ["callArg", [`call${i}`, "0", `x${i}`]],
      ["binds", [`x${i}`, object(i)]],
      ["binds", [`x${i}`, `call${i}`]],
    ]);
  }

  /** What a reader gives for one value of a program with these callers, how many calls it asks about, and how many rows it reads. */
  function reading(
    program: ReturnType<typeof callers>,
    key: string,
    read: Reader,
  ): { value: unknown; asked: number; rows: number } {
    const db = new Database();
    db.add("func", ["f"]);
    db.add("paramOf", ["f", "0", "f#x"]);
    db.add("returnsValue", ["f", "f#read"]);
    db.add("binds", ["f#read", "f#x"]);
    for (const [relation, row] of program.flat()) {
      db.add(relation, row);
    }
    stateCallsOutsideTests(db);
    askResolution(db, [key], "wanted");

    let asked = 0;
    const lookup = vi.spyOn(db, "lookup");
    const value = read(db, key, (keys) => {
      asked += keys.length;
      askResolution(db, keys, "wanted");
    });
    const rows = lookup.mock.results.reduce(
      (sum, { value: found }) => sum + found.length,
      0,
    );
    return { value, asked, rows };
  }

  it("keeps the call, which can give the object of any caller", () => {
    expect(reading(callers(12), "x0", writtenValuesOf).value).toEqual([
      "call0",
      "object0",
    ]);
    expect(reading(callers(1), "x0", writtenValuesOf).value).toEqual([
      "object0",
    ]);
  });

  it.each<[string, Reader]>([
    ["writtenValueOf", writtenValueOf],
    ["writtenStepOf", writtenStepOf],
    ["evaluatedValueOf", evaluatedValueOf],
    ["writtenValuesOf", writtenValuesOf],
  ])("gives the same whichever caller comes first: %s", (_name, read) => {
    for (const key of ["x0", "call0", "f#read"]) {
      const inOrder = reading(callers(30), key, read).value;
      const reversed = reading(callers(30).reverse(), key, read).value;
      expect(reversed).toEqual(inOrder);
    }
  });

  it.each<[string, string, Reader]>([
    ["what a caller ends up with", "x0", writtenValueOf],
    ["what a call gives", "call0", writtenValueOf],
    ["the call a caller ends up with", "x0", writtenStepOf],
    ["the call behind a call", "call0", writtenStepOf],
    ["each value a caller can end up with", "x0", writtenValuesOf],
  ])("asks about a few calls for %s", (_name, key, read) => {
    const few = reading(callers(20), key, read);
    const many = reading(callers(40), key, read);
    expect(many.asked).toBeLessThan(12);
    expect(many.rows / few.rows).toBeLessThan(2.5);
  });
});

describe("a function that returns the call of one of thirty others", () => {
  /** What `pick()` comes to when each of the others returns the object `returned` says. */
  function picked(returned: (i: number) => string): {
    value: string | null;
    asked: string[];
  } {
    const db = new Database();
    db.add("writtenValue", ["picked"]);
    db.add("call", ["picked", "picked#callee"]);
    db.add("binds", ["picked#callee", "pick"]);
    db.add("func", ["pick"]);
    for (let i = 0; i < 30; i += 1) {
      db.add("returnsValue", ["pick", `made${i}`]);
      db.add("writtenValue", [`made${i}`]);
      db.add("call", [`made${i}`, `made${i}#callee`]);
      db.add("binds", [`made${i}#callee`, `make${i}`]);
      db.add("func", [`make${i}`]);
      db.add("returnsValue", [`make${i}`, returned(i)]);
      db.add("writtenValue", [returned(i)]);
    }
    stateCallsOutsideTests(db);
    askResolution(db, ["picked"], "wanted");

    const asked: string[] = [];
    const value = writtenValueOf(db, "picked", (keys) => {
      asked.push(...keys);
      askResolution(db, keys, "wanted");
    });
    return { value, asked };
  }

  it("asks about all thirty before it gives the one object they return", () => {
    const { value, asked } = picked(() => "shared");
    expect(value).toBe("shared");
    expect(new Set(asked).size).toBe(asked.length);
  });

  it("gives nothing when the last of them returns another object", () => {
    const { value } = picked((i) => (i === 29 ? "other" : "shared"));
    expect(value).toBeNull();
  });
});

describe("a parameter its callers fill", () => {
  /**
   * `pick(code)`, read at `pick#read`, with a call into it for each
   * argument given. An argument starting `lit` is a literal, one naming
   * `relay#n` is `relay`'s own parameter, and anything else is a name
   * nothing in the run writes.
   */
  function picked(
    passed: readonly string[],
    relayed: readonly string[] = [],
  ): Database {
    const db = new Database();
    db.add("func", ["pick"]);
    db.add("paramOf", ["pick", "0", "pick#code"]);
    db.add("binds", ["pick#read", "pick#code"]);
    db.add("func", ["relay"]);
    db.add("paramOf", ["relay", "0", "relay#n"]);
    const calls = [
      ...passed.map((argument) => ["pick", argument] as const),
      ...relayed.map((argument) => ["relay", argument] as const),
    ];
    calls.forEach(([callee, argument], i) => {
      db.add("call", [`call${i}`, `callee${i}`]);
      db.add("binds", [`callee${i}`, callee]);
      db.add("callArg", [`call${i}`, "0", argument]);
      if (argument.startsWith("lit")) {
        db.add("writtenValue", [argument]);
      }
    });
    stateCallsOutsideTests(db);
    return db;
  }

  const read = (db: Database): string | null => {
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    ask(["pick#read"]);
    return writtenValueOf(db, "pick#read", ask);
  };

  it("has no single value when one caller passes something nothing settles", () => {
    expect(read(picked(["lit200", "request.code"]))).toBeNull();
  });

  it("still lists what the other callers passed", () => {
    const db = picked(["lit200", "request.code"]);
    read(db);
    expect(writtenValuesOf(db, "pick#read", () => {})).toEqual(["lit200"]);
  });

  it("is the one value every caller passes", () => {
    expect(read(picked(["lit200"]))).toBe("lit200");
  });

  it("is what a caller passing on its own parameter is passed", () => {
    expect(read(picked(["relay#n"], ["lit200"]))).toBe("lit200");
  });

  it("has no single value when a caller further out passes something nothing settles", () => {
    expect(read(picked(["relay#n", "lit200"], ["request.code"]))).toBeNull();
  });

  it("takes no claim from a parameter of a function nothing calls", () => {
    expect(read(picked(["relay#n", "lit200"]))).toBe("lit200");
  });

  describe("that its function may write again", () => {
    const writtenAgain = (...calls: Parameters<typeof picked>): Database => {
      const db = picked(...calls);
      db.add("binds", ["pick#read", "pick:join0"]);
      db.add("writesAllStated", ["pick:join0"]);
      db.add("mayHold", ["pick:join0", "pick#code"]);
      db.add("mayHold", ["pick:join0", "lit404"]);
      db.add("writtenValue", ["lit404"]);
      return db;
    };

    it("has no single value when nothing calls the function", () => {
      expect(read(writtenAgain([]))).toBeNull();
    });

    it("has no single value when the only caller passes on a parameter nothing fills", () => {
      expect(read(writtenAgain(["relay#n"]))).toBeNull();
    });

    it("has what the write gives when a caller passes the same", () => {
      expect(read(writtenAgain(["lit404"]))).toBe("lit404");
      expect(read(writtenAgain(["lit200"]))).toBeNull();
    });
  });

  it("still gives a subject reader what the other callers passed", () => {
    const db = picked(["lit200", "request.code"]);
    read(db);
    const askSubjects = (keys: readonly string[]): void => {
      askResolution(db, keys, "wantedSubject");
    };
    askSubjects(["pick#read"]);
    expect([
      ...writtenValuesByKey(
        db,
        ["pick#read"],
        askSubjects,
        "wantedSubjectWritten",
      ),
    ]).toEqual([["pick#read", "lit200"]]);
  });

  it("leaves a batch's other keys alone", () => {
    const db = picked(["lit200", "request.code"]);
    db.add("func", ["other"]);
    db.add("binds", ["other#read", "lit7"]);
    db.add("writtenValue", ["lit7"]);
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    ask(["pick#read", "other#read"]);
    expect([
      ...writtenValuesByKey(db, ["pick#read", "other#read"], ask),
    ]).toEqual([["other#read", "lit7"]]);
  });
});

describe("a name with several writes", () => {
  /** `path`, read where these writes meet. A write starting `lit` gives a literal. */
  function written(...writes: string[]): Database {
    const db = new Database();
    db.add("binds", ["path#read", "join0"]);
    db.add("writesAllStated", ["join0"]);
    for (const write of writes) {
      db.add("mayHold", ["join0", write]);
      if (write.startsWith("lit")) {
        db.add("writtenValue", [write]);
      }
    }
    return db;
  }

  const read = (db: Database, key = "path#read"): string | null => {
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    ask([key]);
    return writtenValueOf(db, key, ask);
  };

  it("has no single value when one write gives something nothing settles", () => {
    expect(read(written("lit/a", "one#read"))).toBeNull();
  });

  it("still lists what the other writes give", () => {
    const db = written("lit/a", "one#read");
    read(db);
    expect(writtenValuesOf(db, "path#read", () => {})).toEqual(["lit/a"]);
  });

  it("is the value that every write comes down to", () => {
    const db = written("lit/a", "one#read");
    db.add("binds", ["one#read", "lit/a"]);
    expect(read(db)).toBe("lit/a");
  });

  it("is the other write's value beside a placeholder", () => {
    const db = written("lit/a", "undefined");
    db.add("placeholderValue", ["undefined"]);
    expect(read(db)).toBe("lit/a");
  });

  it("has no single value when a join behind the first has such a write", () => {
    const db = written("lit/a", "join1");
    db.add("writesAllStated", ["join1"]);
    db.add("mayHold", ["join1", "lit/a"]);
    db.add("mayHold", ["join1", "one#read"]);
    expect(read(db)).toBeNull();
  });

  it("has no single value where a function returns it", () => {
    const db = written("lit/a", "one#read");
    db.add("writtenValue", ["made"]);
    db.add("call", ["made", "made#callee"]);
    db.add("binds", ["made#callee", "pathOf"]);
    db.add("func", ["pathOf"]);
    db.add("returnsValue", ["pathOf", "path#read"]);
    db.add("binds", ["url#read", "made"]);
    stateCallsOutsideTests(db);
    expect(read(db, "url#read")).toBe("made");
  });
});

describe("a property with several writes", () => {
  const read = (db: Database, key = "url#read"): string | null => {
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wanted");
    };
    ask([key]);
    return writtenValueOf(db, key, ask);
  };

  /** A class whose constructor writes "/a" to `url`, whose `configure` writes this, and whose method reads it. */
  function field(written: string): Database {
    const db = new Database();
    db.add("objectValue", ["Orders"]);
    db.add("initializes", ["Orders", "Orders.new"]);
    db.add("holdsProperty", ["Orders", "configure", "Orders.configure"]);
    db.add("storesProperty", ["Orders.new", "url", "lit/a", "receiver"]);
    db.add("storesProperty", ["Orders.configure", "url", written, "receiver"]);
    db.add("writtenValue", ["lit/a"]);
    db.add("instanceOf", ["self", "Orders"]);
    db.add("readsProperty", ["url#read", "self", "url"]);
    return db;
  }

  it("has no single value when a method writes something nothing settles", () => {
    expect(read(field("env#read"))).toBeNull();
  });

  it("still lists what the other bodies write", () => {
    const db = field("env#read");
    read(db);
    expect(writtenValuesOf(db, "url#read", () => {})).toEqual(["lit/a"]);
  });

  it("is the other write's value beside a placeholder", () => {
    const db = field("none");
    db.add("placeholderValue", ["none"]);
    expect(read(db)).toBe("lit/a");
  });

  it("is the one write's value when the type declares the field without one", () => {
    const db = field("Orders.url");
    db.add("holdsProperty", ["Orders", "url", "Orders.url"]);
    db.add("noValue", ["Orders.url"]);
    expect(read(db)).toBe("lit/a");
  });

  it("has no single value where a local takes it", () => {
    const db = field("env#read");
    db.add("binds", ["local#read", "url#read"]);
    expect(read(db, "local#read")).toBeNull();
  });

  it("is what the subclass writes when only its base writes something nothing settles", () => {
    const db = new Database();
    db.add("objectValue", ["Base"]);
    db.add("objectValue", ["Orders"]);
    db.add("holdsProperty", ["Base", "url", "env#read"]);
    db.add("holdsProperty", ["Orders", "url", "lit/a"]);
    db.add("extends", ["Orders", "Orders#base"]);
    db.add("binds", ["Orders#base", "Base"]);
    db.add("writtenValue", ["lit/a"]);
    db.add("instanceOf", ["self", "Orders"]);
    db.add("readsProperty", ["url#read", "self", "url"]);
    db.add("binds", ["local#read", "url#read"]);
    expect(read(db)).toBe("lit/a");
    expect(read(db, "local#read")).toBe("lit/a");
  });

  /** `opts.url`, where `opts` is an object with "/a" in it or what this write gives. */
  function ofObject(written: string): Database {
    const db = new Database();
    db.add("objectValue", ["options"]);
    db.add("holdsProperty", ["options", "url", "lit/a"]);
    db.add("writtenValue", ["lit/a"]);
    db.add("binds", ["opts#read", "join0"]);
    db.add("writesAllStated", ["join0"]);
    db.add("mayHold", ["join0", "options"]);
    db.add("mayHold", ["join0", written]);
    db.add("readsProperty", ["url#read", "opts#read", "url"]);
    return db;
  }

  it("has no single value when the object may be one nothing settles", () => {
    expect(read(ofObject("given#call"))).toBeNull();
  });

  it("has no single value when the object may be a text", () => {
    const db = ofObject("lit/b");
    db.add("writtenValue", ["lit/b"]);
    expect(read(db)).toBeNull();
  });

  it("is the only object's value when the other write gives a placeholder", () => {
    const db = ofObject("nothing");
    db.add("placeholderValue", ["nothing"]);
    expect(read(db)).toBe("lit/a");
  });
});
