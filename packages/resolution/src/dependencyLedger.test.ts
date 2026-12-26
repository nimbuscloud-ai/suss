import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  type Changes,
  type Dependencies,
  DependencyLedger,
  FactLog,
  hashString,
  mergeStoredDependencies,
  noDependencies,
  packHashes,
  type StoredDependencies,
  stillValid,
  unpackHashes,
  WatchedMap,
} from "./dependencyLedger.js";
import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import {
  askResolution,
  askResolutionUnder,
  isObserved,
  noteFactsRead,
  noteKeyRead,
  noteLookup,
  observeDemand,
  underQuestionSpend,
} from "./program.js";
import { closeGroup } from "./questionGroup.js";

const ORDERS = "/project/orders.rb";
const BILLING = "/project/billing.rb";
const REPORTS = "/project/reports.rb";

/** A project where `load` in the orders file is bound to a function the billing file defines. */
function boundProject(): Database {
  const db = new Database();
  db.add("func", [`${BILLING}:10-40`]);
  db.add("binds", [`${ORDERS}#load`, `${BILLING}:10-40`]);
  return db;
}

describe("DependencyLedger", () => {
  it("finds the file a key starts with, or is", () => {
    const ledger = new DependencyLedger([ORDERS, BILLING]);

    expect(ledger.fileOf(`${ORDERS}:1-9`)).toBe(ORDERS);
    expect(ledger.fileOf(`${ORDERS}#load`)).toBe(ORDERS);
    expect(ledger.fileOf(BILLING)).toBe(BILLING);
    expect(ledger.fileOf("load")).toBeNull();
    expect(ledger.fileOf(`${REPORTS}:1-9`)).toBeNull();
  });

  it("charges a question's keys to the work that asked it, and drops names", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const charge = noDependencies();

    ledger.charging(charge, () => askResolution(db, [`${ORDERS}#load`]));
    closeGroup(db);

    expect(charge.values).toContain(`${ORDERS}#load`);
    expect(charge.values).toContain(`${BILLING}:10-40`);
    expect([...charge.values].every((value) => ledger.fileOf(value))).toBe(
      true,
    );
  });

  it("charges a question asked again with what it touched the first time, before its rows go and after", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const [first, second, afterClosing] = [1, 2, 3].map(noDependencies);
    const ask = () => askResolution(db, [`${ORDERS}#load`]);

    ledger.charging(first as Dependencies, ask);
    ledger.charging(second as Dependencies, ask);
    closeGroup(db);
    ledger.charging(afterClosing as Dependencies, ask);

    expect(db.facts("wanted")).toEqual([]);
    const touched = [...(first as Dependencies).values].sort();
    expect(touched).toContain(`${BILLING}:10-40`);
    expect([...(second as Dependencies).values].sort()).toEqual(touched);
    expect([...(afterClosing as Dependencies).values].sort()).toEqual(touched);
  });

  it("asks a question again when it led to too many rows to remember", () => {
    const db = boundProject();
    const names = Array.from({ length: 1_200 }, (_, at) => `${REPORTS}#a${at}`);
    names.forEach((name, at) => {
      db.add("binds", [name, names[at + 1] ?? `${ORDERS}#load`]);
    });
    const ledger = new DependencyLedger([ORDERS, BILLING, REPORTS]);
    observeDemand(db, ledger);
    const first = noDependencies();
    const later = noDependencies();
    const ask = () => askResolution(db, [names[0] as string]);

    ledger.charging(first, ask);
    closeGroup(db);
    ledger.charging(later, ask);

    expect(db.facts("wanted")).toEqual([[names[0]]]);
    closeGroup(db);
    expect(first.values).toContain(`${BILLING}:10-40`);
    expect(later.values).toEqual(first.values);
  });

  it("stores what a question touched while its rows are still there", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const early = noDependencies();
    const late = noDependencies();

    ledger.charging(early, () => askResolution(db, [`${ORDERS}#load`]));
    ledger.charging(late, () => askResolution(db, [`${ORDERS}#load`]));
    const stored = ledger.store(early);
    closeGroup(db);

    expect(unpackHashes(stored.values)).toContain(
      hashString(`${BILLING}:10-40`),
    );
    expect(ledger.store(late)).toEqual(stored);
  });

  it("charges nothing of the questions other work asked in the same group", () => {
    const db = boundProject();
    db.add("func", [`${REPORTS}:1-9`]);
    db.add("binds", [`${ORDERS}#report`, `${REPORTS}:1-9`]);
    const ledger = new DependencyLedger([ORDERS, BILLING, REPORTS]);
    observeDemand(db, ledger);
    const load = noDependencies();
    const report = noDependencies();

    ledger.charging(load, () => askResolution(db, [`${ORDERS}#load`]));
    ledger.charging(report, () => askResolution(db, [`${ORDERS}#report`]));
    closeGroup(db);

    expect(load.values).toContain(`${BILLING}:10-40`);
    expect(load.values).not.toContain(`${REPORTS}:1-9`);
    expect(report.values).toContain(`${REPORTS}:1-9`);
    expect(report.values).not.toContain(`${BILLING}:10-40`);
  });

  it.each([
    ["the same group", () => {}],
    ["a later group", closeGroup],
  ])(
    "charges a value with what each caller passes when another value of %s came through the same parameter",
    (_group, between) => {
      const db = new Database();
      const [first, second] = [`${ORDERS}#first`, `${ORDERS}#second`];
      const parameter = `${ORDERS}:10-40#code`;
      db.add("func", [`${ORDERS}:10-40`]);
      db.add("paramOf", [`${ORDERS}:10-40`, "0", parameter]);
      db.add("binds", [first, parameter]);
      db.add("binds", [second, parameter]);
      for (const file of [BILLING, REPORTS]) {
        db.add("call", [`${file}:1-20`, `${file}:1-4`]);
        db.add("binds", [`${file}:1-4`, `${ORDERS}:10-40`]);
        db.add("callArg", [`${file}:1-20`, "0", `${file}:5-8`]);
        db.add("writtenValue", [`${file}:5-8`]);
      }
      stateCallsOutsideTests(db);
      const ledger = new DependencyLedger([ORDERS, BILLING, REPORTS]);
      observeDemand(db, ledger);
      const later = noDependencies();

      ledger.charging(noDependencies(), () =>
        askResolution(db, [first], "wantedWritten"),
      );
      between(db);
      ledger.charging(later, () =>
        askResolution(db, [second], "wantedWritten"),
      );
      closeGroup(db);

      expect(later.values).toContain(`${BILLING}:5-8`);
      expect(later.values).toContain(`${REPORTS}:5-8`);
    },
  );

  it("charges nothing for a question asked while no work is being charged", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    askResolution(db, [`${ORDERS}#load`]);
    askResolution(db, [`${ORDERS}#load`]);
    const later = noDependencies();

    ledger.charging(later, () => askResolution(db, [`${ORDERS}#load`]));
    closeGroup(db);

    expect(later.values).toContain(`${BILLING}:10-40`);
  });

  it("charges every piece of work that is running, the outer one included", async () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const outer = noDependencies();
    const inner = noDependencies();

    await ledger.chargingAsync(outer, async () => {
      ledger.charging(inner, () => askResolution(db, [`${ORDERS}#load`]));
    });
    closeGroup(db);

    expect(outer.values).toContain(`${BILLING}:10-40`);
    expect(inner.values).toContain(`${BILLING}:10-40`);
  });

  it("charges syntax reads by file, facts read without a question by key, and lookups by what came back", () => {
    const db = new Database();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const charge = noDependencies();

    ledger.charging(charge, () => {
      noteKeyRead(db, `${BILLING}:10-40`);
      noteKeyRead(db, "load");
      noteFactsRead(db, `${ORDERS}:5-9`);
      noteLookup(db, "topLevel load", "one");
    });
    noteLookup(db, "topLevel save", "none");

    expect([...charge.files]).toEqual([BILLING]);
    expect([...charge.values]).toEqual([`${ORDERS}:5-9`]);
    expect([...charge.checks]).toEqual([["topLevel load", hashString("one")]]);
  });

  it("marks every piece of work that is running when a hook throws, and stores the mark", () => {
    const ledger = new DependencyLedger([ORDERS]);
    const outer = noDependencies();
    const inner = noDependencies();
    const after = noDependencies();

    ledger.charging(outer, () => {
      ledger.charging(inner, () => ledger.hookThrew());
      ledger.charging(after, () => ledger.readFile(ORDERS));
    });
    ledger.hookThrew();

    expect(ledger.store(outer).hookThrew).toBe(true);
    expect(ledger.store(inner).hookThrew).toBe(true);
    expect(ledger.store(after)).not.toHaveProperty("hookThrew");
  });

  it("stops telling a database's observer once it is let go", () => {
    const db = new Database();
    const release = observeDemand(db, new DependencyLedger([]));

    expect(isObserved(db)).toBe(true);
    release();
    expect(isObserved(db)).toBe(false);
  });

  describe("a question under an allocation site", () => {
    const SITE = `${ORDERS}:1-2`;
    const underSite = (db: Database, questionBudget?: number) =>
      askResolutionUnder(
        db,
        [[`${ORDERS}#load`, SITE]],
        undefined,
        questionBudget,
      );

    it("is charged with what it touched", () => {
      const db = boundProject();
      const ledger = new DependencyLedger([ORDERS, BILLING]);
      observeDemand(db, ledger);
      const charge = noDependencies();

      ledger.charging(charge, () => underSite(db));
      closeGroup(db);

      expect(charge.values).toContain(SITE);
      expect(charge.values).toContain(`${BILLING}:10-40`);
    });

    it("is charged with its own keys when it was given up, and costs nothing later", () => {
      const db = boundProject();
      const ledger = new DependencyLedger([ORDERS, BILLING]);
      observeDemand(db, ledger);
      const first = noDependencies();
      const later = noDependencies();

      ledger.charging(first, () => underSite(db, 1));
      closeGroup(db);
      const spent = underQuestionSpend(db);
      ledger.charging(later, () => underSite(db));
      closeGroup(db);

      expect(spent.abandoned).toBe(1);
      expect(first.values).toEqual(new Set([SITE, `${ORDERS}#load`]));
      expect(later.values).toEqual(first.values);
      expect(underQuestionSpend(db)).toEqual(spent);
    });

    it("costs the run nothing when it is asked again to charge it", () => {
      const db = boundProject();
      const ledger = new DependencyLedger([ORDERS, BILLING]);
      observeDemand(db, ledger);
      underSite(db);
      closeGroup(db);
      const spent = underQuestionSpend(db);
      const later = noDependencies();

      ledger.charging(later, () => underSite(db));
      closeGroup(db);

      expect(later.values).toContain(`${BILLING}:10-40`);
      expect(underQuestionSpend(db)).toEqual(spent);
    });
  });

  it("charges nothing for a question about a value that no file has", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const charge = noDependencies();

    ledger.charging(charge, () => askResolution(db, ["load"]));
    closeGroup(db);

    expect([...charge.values]).toEqual([]);
  });

  it("stores dependencies by hash, hashing each value once", () => {
    const ledger = new DependencyLedger([ORDERS]);
    const charge = noDependencies();
    charge.files.add(ORDERS);
    charge.values.add(`${ORDERS}:1-9`);
    charge.checks.set("blocks Order", 7);

    const stored = ledger.store(charge);

    expect(unpackHashes(stored.files)).toEqual([hashString(ORDERS)]);
    expect(unpackHashes(stored.values)).toEqual([hashString(`${ORDERS}:1-9`)]);
    expect(stored.checks).toEqual([["blocks Order", 7]]);
  });

  it("hashes a value the same in two checkouts, with paths as the cache writes them", () => {
    const inCheckout = (root: string): DependencyLedger =>
      new DependencyLedger([`${root}/orders.rb`], (text) =>
        text.replaceAll(root, "<checkout>"),
      );
    const one = inCheckout("/work/one");
    const two = inCheckout("/work/two");

    expect(one.hashOf("/work/one/orders.rb:1-9")).toBe(
      two.hashOf("/work/two/orders.rb:1-9"),
    );
    expect(one.hashOfText("blocks /work/one/orders.rb")).toBe(
      two.hashOfText("blocks /work/two/orders.rb"),
    );
    expect(one.hashOf("/work/one/orders.rb:1-9")).not.toBe(
      hashString("/work/one/orders.rb:1-9"),
    );
  });
});

describe("stillValid", () => {
  const stored: StoredDependencies = {
    files: packHashes([hashString(ORDERS)]),
    values: packHashes([hashString(`${BILLING}:10-40`)]),
    checks: [["topLevel load", hashString("one")]],
  };
  const changes = (overrides: Partial<Changes>): Changes => ({
    files: new Set(),
    values: new Set(),
    lookAgain: () => "one",
    ...overrides,
  });

  it("holds while nothing it depended on changed", () => {
    expect(stillValid(stored, changes({}))).toBe(true);
  });

  it("fails on a changed file, a changed value, or a lookup that comes back different", () => {
    expect(
      stillValid(stored, changes({ files: new Set([hashString(ORDERS)]) })),
    ).toBe(false);
    expect(
      stillValid(
        stored,
        changes({ values: new Set([hashString(`${BILLING}:10-40`)]) }),
      ),
    ).toBe(false);
    expect(stillValid(stored, changes({ lookAgain: () => "two" }))).toBe(false);
    expect(stillValid(stored, changes({ lookAgain: () => null }))).toBe(false);
  });

  it("fails on work a hook threw in, though what it depended on is the same", () => {
    expect(stillValid({ ...stored, hookThrew: true }, changes({}))).toBe(false);
  });

  it("merges two stored records into one that depends on both", () => {
    const other: StoredDependencies = {
      files: packHashes([hashString(BILLING)]),
      values: "",
      checks: [["topLevel save", 3]],
    };

    const merged = mergeStoredDependencies(stored, other);

    expect(unpackHashes(merged.files).sort()).toEqual(
      [hashString(ORDERS), hashString(BILLING)].sort(),
    );
    expect(merged.checks).toHaveLength(2);
    expect(merged).not.toHaveProperty("hookThrew");
  });

  it("merges a record a hook threw in with one it did not into a record it threw in", () => {
    const threw: StoredDependencies = { ...stored, hookThrew: true };

    expect(mergeStoredDependencies(stored, threw).hookThrew).toBe(true);
    expect(mergeStoredDependencies(threw, stored).hookThrew).toBe(true);
  });
});

describe("WatchedMap", () => {
  it("reports every lookup, found or not", () => {
    const seen: string[] = [];
    const map = new WatchedMap([["Order", 1]], (key, value) =>
      seen.push(`${key}=${value ?? "-"}`),
    );

    expect(map.get("Order")).toBe(1);
    expect(map.has("Invoice")).toBe(false);
    expect(seen).toEqual(["Order=1", "Invoice=-"]);
  });
});

/** One run's facts: each file's own rows, then the rows that join files, with a question asked after them. */
function loggedRun(
  own: Record<string, [string, string[]][]>,
  joined: [string, string[]][],
  asked: string[] = [],
): FactLog {
  const db = new Database();
  const ledger = new DependencyLedger([ORDERS, BILLING, REPORTS]);
  observeDemand(db, ledger);
  const log = new FactLog(db, ledger);
  for (const [file, rows] of Object.entries(own)) {
    log.startFile();
    for (const [relation, row] of rows) {
      db.add(relation, row);
    }
    log.endFile(file);
  }
  log.startJoined();
  for (const [relation, row] of joined) {
    db.add(relation, row);
  }
  askResolution(db, asked);
  log.endJoined();
  return log;
}

describe("FactLog", () => {
  const files = [ORDERS, BILLING, REPORTS];
  const before = {
    [ORDERS]: [["readsName", [`${ORDERS}:5-9`, `${ORDERS}#Invoice`]]],
    [BILLING]: [
      ["func", [`${BILLING}:10-40`]],
      ["func", [`${BILLING}:50-80`]],
    ],
    [REPORTS]: [["func", [`${REPORTS}:1-9`]]],
  } as Record<string, [string, string[]][]>;
  const bindings: [string, string[]][] = [
    ["binds", [`${ORDERS}#Invoice`, `${BILLING}:10-40`]],
  ];

  it("says which keys' rows changed in an edited file, and leaves the rest", () => {
    const stored = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );
    const after = loggedRun(
      {
        ...before,
        [BILLING]: [
          ["func", [`${BILLING}:10-40`]],
          ["func", [`${BILLING}:62-92`]],
        ],
      },
      bindings,
    );

    const changed = after.changedValues(new Set([BILLING]), stored);

    expect(changed.has(hashString(`${BILLING}:50-80`))).toBe(true);
    expect(changed.has(hashString(`${BILLING}:62-92`))).toBe(true);
    expect(changed.has(hashString(`${BILLING}:10-40`))).toBe(false);
    expect(changed.has(hashString(`${ORDERS}#Invoice`))).toBe(false);
  });

  it("leaves a key alone when a key beside it in a joining row only moved", () => {
    const stored = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );
    const after = loggedRun(
      { ...before, [BILLING]: [["func", [`${BILLING}:12-42`]]] },
      [["binds", [`${ORDERS}#Invoice`, `${BILLING}:12-42`]]],
    );

    const changed = after.changedValues(new Set([BILLING]), stored);

    expect(changed.has(hashString(`${ORDERS}#Invoice`))).toBe(false);
  });

  it("marks a key in an unedited file when its binding moves to a definition in another file", () => {
    const stored = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );
    const after = loggedRun(
      { ...before, [REPORTS]: [["func", [`${REPORTS}:1-9`]]] },
      [["binds", [`${ORDERS}#Invoice`, `${REPORTS}:1-9`]]],
    );

    const changed = after.changedValues(new Set([REPORTS]), stored);

    expect(changed.has(hashString(`${ORDERS}#Invoice`))).toBe(true);
  });

  it("leaves out answers a question added, names, and a key said twice in one row", () => {
    const stored = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );
    const after = loggedRun(
      {
        ...before,
        [ORDERS]: [
          ...(before[ORDERS] ?? []),
          ["callsNamed", [`${ORDERS}:5-9`, "render"]],
          ["sameAs", [`${ORDERS}:5-9`, `${ORDERS}:5-9`]],
        ],
      },
      [
        ...bindings,
        ["wantedResolves", [`${ORDERS}#Invoice`, `${REPORTS}:1-9`]],
      ],
    );

    const changed = after.changedValues(
      new Set([ORDERS, "/project/unlogged.rb"]),
      stored,
    );

    expect(changed.has(hashString(`${ORDERS}:5-9`))).toBe(true);
    expect(changed.has(hashString("render"))).toBe(false);
    expect(changed.has(hashString(`${ORDERS}#Invoice`))).toBe(false);
  });

  it("leaves out the rows a question leads to while files are joined", () => {
    // Those rows stay until the group closes. A definition that moved is in
    // them, so every key it was reached through would count as changed.
    const question = [`${ORDERS}#Invoice`];
    const stored = loggedRun(before, bindings, question).stored(
      files,
      new Map(),
      new Set(),
    );

    expect(stored).toEqual(
      loggedRun(before, bindings).stored(files, new Map(), new Set()),
    );
  });

  it("marks a key whose joining rows are gone", () => {
    const stored = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );

    const changed = loggedRun(before, []).changedValues(new Set(), stored);

    expect(changed.has(hashString(`${ORDERS}#Invoice`))).toBe(true);
  });

  it("keeps an unchanged file's own digests from the stored run instead of reading them again", () => {
    const first = loggedRun(before, bindings).stored(
      files,
      new Map(),
      new Set(),
    );

    const again = loggedRun({}, bindings).stored(
      files,
      first,
      new Set([ORDERS, BILLING, REPORTS]),
    );

    expect(again.get(BILLING)?.own).toBe(first.get(BILLING)?.own);
  });
});
