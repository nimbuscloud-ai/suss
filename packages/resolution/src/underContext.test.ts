import { describe, expect, it } from "vitest";

import { Database, notLit, rule, variable } from "@suss/datalog";

import { DependencyLedger } from "./dependencyLedger.js";
import {
  askResolution,
  askResolutionUnder,
  observeDemand,
  resolutionUnderProgram,
  UNDER_QUESTION_ROW_BUDGET,
  underQuestionSpend,
} from "./program.js";
import {
  type AskUnder,
  allocationSitesOf,
  comesToUnder,
  fallbackAroundOneUnder,
  isWrittenAsUnder,
  objectOfUnder,
  writtenValueUnder,
} from "./underContext.js";

const askNothing: AskUnder = () => {};

// class Api { constructor(base) { this.client = axios.create(base) } }, with
// two module-level constructions, new Api(urlA) and new Api(urlB).
const TWO_CLIENTS: Array<[string, ...string[]]> = [
  ["objectValue", "Api"],
  ["initializes", "Api", "Api"],
  ["paramOf", "Api", "0", "base"],
  ["writtenValue", "created"],
  ["storesProperty", "Api", "client", "created", "receiver"],
  ["binds", "ApiRef", "Api"],
  ["call", "v1Site", "ApiRef"],
  ["writtenValue", "v1Site"],
  ["callOutsideMethod", "v1Site"],
  ["callOutsideTests", "v1Site"],
  ["callArg", "v1Site", "0", "urlA"],
  ["writtenValue", "urlA"],
  ["binds", "v1", "v1Site"],
  ["call", "v2Site", "ApiRef"],
  ["writtenValue", "v2Site"],
  ["callOutsideMethod", "v2Site"],
  ["callOutsideTests", "v2Site"],
  ["callArg", "v2Site", "0", "urlB"],
  ["writtenValue", "urlB"],
  ["binds", "v2", "v2Site"],
  ["readsProperty", "v1Client", "v1", "client"],
];

function askedDb(pairs: Array<[string, string]>): Database {
  const db = new Database();
  for (const [relation, ...tuple] of TWO_CLIENTS) {
    db.add(relation, tuple);
  }
  askResolutionUnder(db, pairs, resolutionUnderProgram());
  return db;
}

describe("reading an answer under one allocation site", () => {
  it("gives each construction its own argument", () => {
    const db = askedDb([
      ["base", "v1Site"],
      ["base", "v2Site"],
    ]);

    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual(["urlA"]);
    expect(isWrittenAsUnder(db, "base", "v2Site")).toEqual(["urlB"]);
  });

  it("gives nothing back for a pair nobody asked about", () => {
    const db = askedDb([["base", "v1Site"]]);

    expect(isWrittenAsUnder(db, "base", "v2Site")).toEqual([]);
  });

  it("leaves the constructor's parameter open under a construction a test writes", () => {
    const db = new Database();
    for (const [relation, ...tuple] of TWO_CLIENTS) {
      const testWrites =
        relation === "callOutsideTests" && tuple[0] === "v2Site";
      if (!testWrites) {
        db.add(relation, tuple);
      }
    }
    askResolutionUnder(
      db,
      [
        ["base", "v1Site"],
        ["base", "v2Site"],
      ],
      resolutionUnderProgram(),
    );

    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual(["urlA"]);
    expect(isWrittenAsUnder(db, "base", "v2Site")).toEqual([]);
  });

  it("reads a field off a name for the construction", () => {
    const db = askedDb([["v1Client", "v1Site"]]);

    expect(isWrittenAsUnder(db, "v1Client", "v1Site")).toEqual(["created"]);
  });

  it("gives back the class a name comes to and the site it refers to", () => {
    const db = askedDb([["v1", "v1Site"]]);

    expect(comesToUnder(db, "v1", "v1Site")).toEqual(["Api"]);
    expect(objectOfUnder(db, "v1", "v1Site")).toEqual(["v1Site"]);
  });

  it("settles on the one answer a site gives, and declines two", () => {
    const db = askedDb([
      ["base", "v1Site"],
      ["base", "v2Site"],
    ]);
    db.add("wantedIsWrittenAsUnder", ["base", "v2Site", "urlC"]);

    expect(writtenValueUnder(db, "base", "v1Site", askNothing)).toBe("urlA");
    expect(writtenValueUnder(db, "base", "v2Site", askNothing)).toBe(null);
    expect(writtenValueUnder(db, "base", "noSite", askNothing)).toBe(null);
  });

  it("reads a value written as a fallback as the fallback, as the context-free reader does", () => {
    // constructor(base) { this.base = base || "/api" }
    const db = new Database();
    for (const [relation, ...tuple] of [
      ...TWO_CLIENTS,
      ["writtenValue", "slash"],
      ["fallbackBranch", "either", "base"],
      ["fallbackBranch", "either", "slash"],
      ["storesProperty", "Api", "base", "either", "receiver"],
      ["readsProperty", "v1Base", "v1", "base"],
    ] as Array<[string, ...string[]]>) {
      db.add(relation, tuple);
    }
    const ask: AskUnder = (pairs) => {
      askResolutionUnder(db, pairs, resolutionUnderProgram());
    };
    ask([["v1Base", "v1Site"]]);

    expect(isWrittenAsUnder(db, "v1Base", "v1Site").sort()).toEqual([
      "slash",
      "urlA",
    ]);
    expect(writtenValueUnder(db, "v1Base", "v1Site", ask)).toBe("either");
  });

  it("reads a fallback whose first branch came to nothing as the default, and a value reader reads it whole", () => {
    // constructor() { this.base = this.configured || "/api" }, with nothing that writes `configured`.
    const db = new Database();
    for (const [relation, ...tuple] of [
      ...TWO_CLIENTS,
      ["writtenValue", "slash"],
      ["fallbackBranch", "either", "unset"],
      ["fallbackBranch", "either", "slash"],
      ["storesProperty", "Api", "base", "either", "receiver"],
      ["readsProperty", "v1Base", "v1", "base"],
    ] as Array<[string, ...string[]]>) {
      db.add(relation, tuple);
    }
    const ask: AskUnder = (pairs) => {
      askResolutionUnder(db, pairs, resolutionUnderProgram());
    };
    ask([["v1Base", "v1Site"]]);

    expect(writtenValueUnder(db, "v1Base", "v1Site", ask)).toBe("slash");
    expect(fallbackAroundOneUnder(db, "v1Base", "v1Site", ask)).toBe("either");
    expect(fallbackAroundOneUnder(db, "base", "v1Site", ask)).toBe(null);
  });

  it("costs nothing to ask the same pair twice", () => {
    const db = askedDb([["base", "v1Site"]]);
    const before = db.size("wantedIsWrittenAsUnder");

    askResolutionUnder(db, [["base", "v1Site"]], resolutionUnderProgram());

    expect(db.size("wantedIsWrittenAsUnder")).toBe(before);
  });
});

describe("a question that runs past its budget", () => {
  function factsDb(): Database {
    const db = new Database();
    for (const [relation, ...tuple] of TWO_CLIENTS) {
      db.add(relation, tuple);
    }
    return db;
  }

  const askWithin = (db: Database, rows: number): string =>
    askResolutionUnder(
      db,
      [["base", "v1Site"]],
      resolutionUnderProgram(),
      rows,
    );

  it("is given up on and says so", () => {
    expect(askWithin(factsDb(), 1)).toBe("abandoned");
  });

  it("leaves no answer and no question behind", () => {
    const db = factsDb();
    askWithin(db, 1);

    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual([]);
    expect(writtenValueUnder(db, "base", "v1Site", askNothing)).toBe(null);
    expect(db.size("wantedUnder")).toBe(0);
  });

  it("is not asked again, even with room to answer it", () => {
    const db = factsDb();
    askWithin(db, 1);

    expect(askWithin(db, 1_000_000)).toBe("answered");
    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual([]);
  });

  it("leaves the next question able to answer", () => {
    const db = factsDb();
    askWithin(db, 1);

    askResolutionUnder(db, [["base", "v2Site"]], resolutionUnderProgram());

    expect(isWrittenAsUnder(db, "base", "v2Site")).toEqual(["urlB"]);
  });

  it("charges what it read against the run, answered or not", () => {
    const db = factsDb();
    askResolutionUnder(db, [["base", "v1Site"]], resolutionUnderProgram());
    const afterOne = underQuestionSpend(db);

    askResolutionUnder(db, [["base", "v2Site"]], resolutionUnderProgram());
    const afterTwo = underQuestionSpend(db);

    expect(afterOne.rows).toBeGreaterThan(0);
    expect(afterTwo.rows).toBeGreaterThan(afterOne.rows);
    expect(afterTwo.asked).toBe(2);
  });

  it("runs out at the same row whether or not the run keeps a cache", () => {
    const needed = factsDb();
    askWithin(needed, UNDER_QUESTION_ROW_BUDGET);
    const { rows } = underQuestionSpend(needed);
    const observed = (): Database => {
      const db = factsDb();
      observeDemand(db, new DependencyLedger([]));
      return db;
    };

    expect(askWithin(factsDb(), rows)).toBe("answered");
    expect(askWithin(observed(), rows)).toBe("answered");
    expect(askWithin(factsDb(), rows - 1)).toBe("abandoned");
    expect(askWithin(observed(), rows - 1)).toBe("abandoned");
  });

  it("hands back anything else the rules throw", () => {
    const malformed = {
      rules: [rule("bad", [variable("x")], [notLit("blocked", variable("z"))])],
      demandDriven: [],
      demands: [],
    };

    expect(() =>
      askResolutionUnder(factsDb(), [["base", "v1Site"]], malformed),
    ).toThrow('unbound variable "z"');
  });
});

describe("a run that has spent its rows on questions", () => {
  function factsDb(): Database {
    const db = new Database();
    for (const [relation, ...tuple] of TWO_CLIENTS) {
      db.add(relation, tuple);
    }
    return db;
  }

  /** Enough for one question and not for a second. */
  const runOf = (rows: number) => (db: Database, pair: [string, string]) =>
    askResolutionUnder(
      db,
      [pair],
      resolutionUnderProgram(),
      UNDER_QUESTION_ROW_BUDGET,
      rows,
    );

  it("answers what it can afford and gives up the rest", () => {
    const db = factsDb();
    const ask = runOf(1);

    expect(ask(db, ["base", "v1Site"])).toBe("answered");
    expect(ask(db, ["base", "v2Site"])).toBe("abandoned");
    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual(["urlA"]);
    expect(isWrittenAsUnder(db, "base", "v2Site")).toEqual([]);
  });

  it("never puts the question it cannot afford", () => {
    const db = factsDb();
    const ask = runOf(1);
    ask(db, ["base", "v1Site"]);
    const before = db.size("wantedUnder");

    ask(db, ["base", "v2Site"]);

    expect(db.size("wantedUnder")).toBe(before);
    expect(underQuestionSpend(db).skipped).toBe(1);
  });

  it("counts every question it was asked, spent or not", () => {
    const db = factsDb();
    const ask = runOf(1);
    ask(db, ["base", "v1Site"]);
    ask(db, ["base", "v2Site"]);

    const spend = underQuestionSpend(db);
    expect(spend.asked).toBe(2);
    expect(spend.skipped).toBe(1);
    expect(spend.abandoned).toBe(0);
  });

  it("asks everything when the run has rows to spare", () => {
    const db = factsDb();
    const ask = runOf(10_000_000);

    expect(ask(db, ["base", "v1Site"])).toBe("answered");
    expect(ask(db, ["base", "v2Site"])).toBe("answered");
    expect(underQuestionSpend(db).skipped).toBe(0);
  });
});

describe("a parameter of a method called off a construction", () => {
  // class Sender { send(body) {} }, then `s = new Sender(); s.send(payload)`
  // at module level, beside `unrelated` other calls of plain functions.
  function senderDb(unrelated: number): Database {
    const facts: Array<[string, ...string[]]> = [
      ["objectValue", "Sender"],
      ["holdsProperty", "Sender", "send", "sendFn"],
      ["func", "sendFn"],
      ["paramOf", "sendFn", "0", "body"],
      ["binds", "SenderRef", "Sender"],
      ["call", "sSite", "SenderRef"],
      ["callOutsideMethod", "sSite"],
      ["callOutsideTests", "sSite"],
      ["binds", "s", "sSite"],
      ["readsProperty", "sendCallee", "s", "send"],
      ["call", "sendCall", "sendCallee"],
      ["callOutsideMethod", "sendCall"],
      ["callOutsideTests", "sendCall"],
      ["callArg", "sendCall", "0", "payload"],
      ["writtenValue", "payload"],
    ];
    for (let i = 0; i < unrelated; i++) {
      facts.push(
        ["func", `helper${i}`],
        ["binds", `helperRef${i}`, `helper${i}`],
        ["call", `helperCall${i}`, `helperRef${i}`],
        ["callOutsideMethod", `helperCall${i}`],
        ["callOutsideTests", `helperCall${i}`],
      );
    }
    const db = new Database();
    for (const [relation, ...tuple] of facts) {
      db.add(relation, tuple);
    }
    return db;
  }

  function askBody(db: Database): number {
    askResolutionUnder(db, [["body", "sSite"]], resolutionUnderProgram());
    return underQuestionSpend(db).rows;
  }

  it("arrives at the argument the call under that site passes", () => {
    const db = senderDb(0);
    askBody(db);

    expect(isWrittenAsUnder(db, "body", "sSite")).toEqual(["payload"]);
  });

  it("reads the same rows however many other calls the project makes", () => {
    expect(askBody(senderDb(200))).toBe(askBody(senderDb(10)));
  });
});

describe("where a class was made", () => {
  function sitesIn(facts: Array<[string, ...string[]]>): string[] {
    const db = new Database();
    for (const [relation, ...tuple] of facts) {
      db.add(relation, tuple);
    }
    askResolution(db, ["Api"], "wantedSites");
    return allocationSitesOf(db, "Api");
  }

  it("gives every construction written with the class's name", () => {
    expect(sitesIn(TWO_CLIENTS).sort()).toEqual(["v1Site", "v2Site"]);
  });

  it("lists them by file and place, whatever order the facts came in", () => {
    const sites = ["app/b.py:5-9", "app/a.py:120-130", "app/a.py:40-60"];
    const facts: Array<[string, ...string[]]> = [
      ["objectValue", "Api"],
      ["initializes", "Api", "Api"],
      ["binds", "ApiRef", "Api"],
    ];
    for (const site of sites) {
      facts.push(["call", site, "ApiRef"], ["writtenValue", site]);
    }

    const inOrder = ["app/a.py:40-60", "app/a.py:120-130", "app/b.py:5-9"];
    expect(sitesIn(facts)).toEqual(inOrder);
    expect(sitesIn([...facts].reverse())).toEqual(inOrder);
  });

  it("gives nothing for a class nothing constructs", () => {
    expect(
      sitesIn([
        ["objectValue", "Api"],
        ["initializes", "Api", "Api"],
      ]),
    ).toEqual([]);
  });
});
