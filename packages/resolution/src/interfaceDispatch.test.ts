// A call through an interface, over facts written by hand in the shapes
// Go and Rust state, so what is under test is which types count and how
// the read is followed, not any one language's facts.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  askResolution,
  askResolutionUnder,
  comesToUnder,
  interfaceReadOutcomes,
  NO_CONTEXT_NAME,
  resolutionProgram,
  resolvedFunctions,
  stateImplementations,
} from "./index.js";

type Fact = [string, ...string[]];

const PROGRAM = resolutionProgram();

function load(...groups: readonly (readonly Fact[])[]): Database {
  const db = new Database();
  for (const [name, ...tuple] of groups.flat()) {
    db.add(name, tuple);
  }
  return db;
}

/** A method `name` of `owner` declared at `key`, taking `count` parameters of one type. */
function method(
  owner: string,
  name: string,
  key: string,
  count: string,
  takes = "int",
): Fact[] {
  return [
    ["func", key],
    ["holdsProperty", owner, name, key],
    ["paramCount", key, count],
    ...Array.from(
      { length: Number(count) },
      (_, at): Fact => ["methodType", key, `${at}`, takes],
    ),
  ];
}

/**
 * ```go
 * type Repo interface { Find(id int) error; Close() }
 * type pgRepo struct{}
 * func (r *pgRepo) Find(id int) error { ... }
 * func (r *pgRepo) Close() {}
 * func handle(repo Repo) { repo.Find(1) }
 * ```
 */
const REPO = "f:0-50";
const PG = "f:60-80";
const PG_FIND = "f:90-140";
const RECEIVER = "f:230-234";
const READ = "f:230-239";

const GO: readonly Fact[] = [
  ["objectValue", REPO],
  ["interfaceType", REPO],
  ["holdsProperty", REPO, "Find", "f:20-35"],
  ["paramCount", "f:20-35", "1"],
  ["methodType", "f:20-35", "0", "int"],
  ["holdsProperty", REPO, "Close", "f:36-45"],
  ["paramCount", "f:36-45", "0"],
  ["objectValue", PG],
  ...method(PG, "Find", PG_FIND, "1"),
  ...method(PG, "Close", "f:141-160", "0"),
  ["instanceOf", RECEIVER, REPO],
  ["readsProperty", READ, RECEIVER, "Find"],
];

/** `type memRepo struct{}`, with both of Repo's methods, at `key`. */
function memRepo(key: string, findTakes = "int"): Fact[] {
  return [
    ["objectValue", key],
    ...method(key, "Find", `${key}:find`, "1", findTakes),
    ...method(key, "Close", `${key}:close`, "0"),
  ];
}

function resolves(db: Database, key: string): string[] {
  askResolution(db, [key], "wanted", PROGRAM);
  return resolvedFunctions(db, key).sort();
}

function outcomeOf(db: Database): unknown {
  stateImplementations(db, PROGRAM);
  return interfaceReadOutcomes(db, [READ], PROGRAM).get(READ);
}

describe("a call through an interface", () => {
  it("is followed into the method of the one type whose methods cover the interface's", () => {
    const db = load(GO);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
    expect(resolves(db, READ)).toEqual([PG_FIND]);
  });

  it("is not followed before the implementations are stated", () => {
    expect(resolves(load(GO), READ)).toEqual([]);
  });

  it("is left unfollowed with the count when two production types implement it", () => {
    const db = load(GO, memRepo("g:0-10"));

    expect(outcomeOf(db)).toEqual([{ kind: "several", iface: REPO, count: 2 }]);
    expect(resolves(db, READ)).toEqual([]);
  });

  it("does not count a type in test code or a mock, and says when only those implement it", () => {
    const withMock = load(GO, memRepo("g:0-10"), [["typeInTests", "g:0-10"]]);

    expect(outcomeOf(withMock)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
    expect(resolves(withMock, READ)).toEqual([PG_FIND]);

    const onlyMock = load(
      GO.filter((fact) => fact[1] !== PG),
      memRepo("g:0-10"),
      [["typeInTests", "g:0-10"]],
    );

    expect(outcomeOf(onlyMock)).toEqual([
      { kind: "onlyInTests", iface: REPO, count: 1 },
    ]);
  });

  it("does not count a type whose method of the name takes another number of parameters", () => {
    const db = load(GO, [
      ["objectValue", "g:0-10"],
      ...method("g:0-10", "Find", "g:0-10:find", "2"),
      ...method("g:0-10", "Close", "g:0-10:close", "0"),
    ]);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
  });

  it("does not count a type whose method takes or gives back something else", () => {
    const typed: readonly Fact[] = [
      ...GO,
      ["methodType", "f:20-35", "result 0", "error"],
      ["resultCount", "f:20-35", "1"],
    ];
    const other = (takes: string, ...stated: Fact[]): unknown =>
      outcomeOf(load(typed, memRepo("g:0-10", takes), stated));
    const followed = [{ kind: "followed", iface: REPO, implementation: PG }];
    const several = [{ kind: "several", iface: REPO, count: 2 }];

    expect(other("string")).toEqual(followed);
    expect(
      other("int", ["methodType", "g:0-10:find", "result 0", "bool"]),
    ).toEqual(followed);
    expect(other("int", ["resultCount", "g:0-10:find", "2"])).toEqual(followed);
    expect(other("int", ["resultCount", "g:0-10:find", "1"])).toEqual(several);
  });

  it("is in doubt when the one type takes or gives back something that has no type stated", () => {
    const unsure = [
      { kind: "followed", iface: REPO, implementation: PG, unsure: true },
    ];
    const noTypeAt = (key: string): readonly Fact[] =>
      GO.filter((fact) => fact[0] !== "methodType" || fact[1] !== key);
    const oneResult: Fact[] = [
      ["resultCount", "f:20-35", "1"],
      ["resultCount", PG_FIND, "1"],
      ["methodType", "f:20-35", "result 0", "Item"],
    ];

    expect(outcomeOf(load(noTypeAt(PG_FIND)))).toEqual(unsure);
    expect(outcomeOf(load(noTypeAt("f:20-35")))).toEqual(unsure);
    expect(outcomeOf(load(GO, oneResult))).toEqual(unsure);
    expect(
      outcomeOf(
        load(GO, oneResult, [["methodType", PG_FIND, "result 0", "Item"]]),
      ),
    ).toEqual([{ kind: "followed", iface: REPO, implementation: PG }]);
  });

  /** `type tracedRepo struct{ repo Repo }`, or with a named interface that embeds it. */
  const holdingRepo = (type: string, holds = REPO): Fact[] => [
    ["holdsProperty", type, "repo", `${type}:field`],
    ["instanceOf", `${type}:field`, `${type}:fieldType`],
    ["binds", `${type}:fieldType`, holds],
  ];

  it("is in doubt when the one type has a field typed with the interface, since something else goes in there", () => {
    const unsure = [
      { kind: "followed", iface: REPO, implementation: PG, unsure: true },
    ];
    const wider = "f:300-320";

    expect(outcomeOf(load(GO, holdingRepo(PG)))).toEqual(unsure);
    expect(
      outcomeOf(
        load(GO, holdingRepo(PG, wider), [
          ["objectValue", wider],
          ["interfaceType", wider],
          ["extends", wider, "f:310-315"],
          ["extendsNamed", wider, "Repo"],
          ["binds", "f:310-315", REPO],
        ]),
      ),
    ).toEqual(unsure);
    expect(
      outcomeOf(
        load(GO, holdingRepo(PG, wider), [
          ["objectValue", wider],
          ["interfaceType", wider],
        ]),
      ),
    ).toEqual([{ kind: "followed", iface: REPO, implementation: PG }]);
  });

  it("does not count a type that embeds the interface and declares none of its methods", () => {
    const server = "g:0-10";
    const embedding: Fact[] = [
      ["objectValue", server],
      ...holdingRepo(server),
      ["extends", server, `${server}:fieldType`],
      ["extendsNamed", server, "Repo"],
    ];
    const db = load(GO, embedding);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
    expect(resolves(db, READ)).toEqual([PG_FIND]);
    expect(
      outcomeOf(
        load(GO, embedding, method(server, "Find", "g:0-10:find", "1")),
      ),
    ).toEqual([{ kind: "several", iface: REPO, count: 2 }]);
  });

  it("does not follow the one type with a method of the name when the method doesn't fit", () => {
    const db = load(GO, [
      ["resultCount", "f:20-35", "1"],
      ["resultCount", PG_FIND, "2"],
    ]);

    expect(outcomeOf(db)).toEqual([{ kind: "noneInRun", iface: REPO }]);
    expect(resolves(db, READ)).toEqual([]);
  });

  it("does not expect a base it can't read to supply a method the type hides", () => {
    const db = load(GO, [
      ["objectValue", "g:0-10"],
      ["extends", "g:0-10", "g:2-8"],
      ["extendsNamed", "g:0-10", "sql.DB"],
      ...method("g:0-10", "Find", "g:0-10:find", "2"),
      ...method("g:0-10", "Close", "g:0-10:close", "0"),
    ]);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
  });

  it("finds the methods a type promotes from one it embeds, and lets its own method hide one of the same name", () => {
    const base = "g:0-10";
    const db = load(
      GO.filter((fact) => fact[1] !== PG),
      [
        ["objectValue", PG],
        ["extends", PG, "f:65-70"],
        ["extendsNamed", PG, "baseRepo"],
        ["binds", "f:65-70", base],
        ["objectValue", base],
        ...method(base, "Find", "g:0-10:find", "2"),
        ...method(base, "Close", "g:0-10:close", "0"),
        ...method(PG, "Find", PG_FIND, "1"),
      ],
    );

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
    expect(resolves(db, READ)).toEqual([PG_FIND]);
  });

  it("counts the type it embeds as well, when that one covers the interface too", () => {
    const base = "g:0-10";
    const db = load(
      GO.filter((fact) => fact[1] !== PG),
      [
        ["objectValue", PG],
        ["extends", PG, "f:65-70"],
        ["extendsNamed", PG, "baseRepo"],
        ["binds", "f:65-70", base],
        ...memRepo(base),
      ],
    );

    expect(outcomeOf(db)).toEqual([{ kind: "several", iface: REPO, count: 2 }]);
  });

  it("is not sure of a type that covers some of the methods and embeds one the run did not read", () => {
    const db = load(
      GO.filter((fact) => fact[1] !== PG),
      [
        ["objectValue", "g:0-10"],
        ["extends", "g:0-10", "g:2-8"],
        ["extendsNamed", "g:0-10", "sql.DB"],
        ...method("g:0-10", "Find", "g:0-10:find", "1"),
      ],
    );

    expect(outcomeOf(db)).toEqual([{ kind: "unsure", iface: REPO }]);
  });

  it("knows a type that embeds a library type with stated methods gets only those from it", () => {
    const withLibraryBase = (...supplied: Fact[]): Database =>
      load(GO, [
        ["objectValue", "g:0-10"],
        ["extends", "g:0-10", "g:2-8"],
        ["extendsNamed", "g:0-10", "sync.Mutex"],
        ["libraryType", "g:2-8"],
        ...supplied,
        ...method("g:0-10", "Find", "g:0-10:find", "1"),
      ]);
    const followed = [{ kind: "followed", iface: REPO, implementation: PG }];

    expect(outcomeOf(withLibraryBase())).toEqual(followed);
    expect(
      outcomeOf(
        withLibraryBase(
          ["libraryMethod", "g:2-8", "Lock", "0"],
          ["libraryMethod", "g:2-8", "Unlock", "0"],
        ),
      ),
    ).toEqual(followed);
    expect(
      outcomeOf(withLibraryBase(["libraryMethod", "g:2-8", "Close", "0"])),
    ).toEqual([{ kind: "several", iface: REPO, count: 2 }]);
  });

  it("says a call runs library code when the one implementation gets the method from a library type", () => {
    const closeRead = "f:240-249";
    const db = load(
      GO.filter(
        (fact) =>
          fact[0] !== "holdsProperty" || fact[1] !== PG || fact[2] !== "Close",
      ),
      [
        ["extends", PG, "g:2-8"],
        ["extendsNamed", PG, "io.Closer"],
        ["libraryType", "g:2-8"],
        ["libraryMethod", "g:2-8", "Close", "0"],
        ["readsProperty", closeRead, RECEIVER, "Close"],
      ],
    );
    stateImplementations(db, PROGRAM);

    expect(interfaceReadOutcomes(db, [READ, closeRead], PROGRAM)).toEqual(
      new Map([
        [READ, [{ kind: "followed", iface: REPO, implementation: PG }]],
        [closeRead, [{ kind: "fromLibrary", iface: REPO, implementation: PG }]],
      ]),
    );
    expect(resolves(db, closeRead)).toEqual([]);
  });

  it("knows the methods of an interface that embeds a library interface with stated methods", () => {
    const db = load(GO, [
      ["extends", REPO, "f:40-49"],
      ["extendsNamed", REPO, "io.Closer"],
      ["libraryType", "f:40-49"],
      ["libraryMethod", "f:40-49", "Close", "0"],
      ["objectValue", "g:0-10"],
      ...method("g:0-10", "Find", "g:0-10:find", "1"),
    ]);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: REPO, implementation: PG },
    ]);
    expect(resolves(db, READ)).toEqual([PG_FIND]);
  });

  it("is not followed through an interface that embeds one the run did not read", () => {
    const db = load(GO, [
      ["extends", REPO, "f:40-49"],
      ["extendsNamed", REPO, "io.Closer"],
    ]);

    expect(outcomeOf(db)).toEqual([{ kind: "methodsUnknown", iface: REPO }]);
    expect(resolves(db, READ)).toEqual([]);
  });

  it("says the methods are unknown for an interface that only embeds one the run did not read", () => {
    const db = load(
      GO.filter((fact) => fact[0] !== "holdsProperty" || fact[1] !== REPO),
      [
        ["extends", REPO, "f:40-49"],
        ["extendsNamed", REPO, "io.ReadCloser"],
      ],
    );

    expect(outcomeOf(db)).toEqual([{ kind: "methodsUnknown", iface: REPO }]);
  });

  it("says no type in the run implements it when none does", () => {
    const db = load(GO.filter((fact) => fact[1] !== PG));

    expect(outcomeOf(db)).toEqual([{ kind: "noneInRun", iface: REPO }]);
  });

  it("states nothing for an interface with no methods, which every type implements", () => {
    const any = "f:300-320";
    const db = load(GO, [
      ["objectValue", any],
      ["interfaceType", any],
    ]);
    const found = stateImplementations(db, PROGRAM);

    expect([...found.keys()]).toEqual([REPO]);
    expect(db.lookup("implementedBy", 0, any)).toEqual([]);
  });

  it("states nothing in a run with no interface, whatever extends what", () => {
    const db = load(
      GO.filter((fact) => fact[0] !== "interfaceType"),
      [["extends", PG, REPO]],
    );

    expect(stateImplementations(db, PROGRAM)).toEqual(new Map());
    expect(db.facts("implementedBy")).toEqual([]);
  });

  it("leaves out a read off a type that is not an interface", () => {
    const db = load(GO, [
      ["instanceOf", "f:300-302", PG],
      ["readsProperty", "f:300-307", "f:300-302", "Find"],
    ]);
    stateImplementations(db, PROGRAM);

    expect(interfaceReadOutcomes(db, ["f:300-307"], PROGRAM)).toEqual(
      new Map(),
    );
    expect(resolves(db, "f:300-307")).toEqual([PG_FIND]);
  });

  it("is followed, with the library types the value may be instead, when one covers the interface", () => {
    const db = load(GO, [
      ["libraryValueType", "sql.Finder"],
      ["libraryMethod", "sql.Finder", "Find", "1"],
      ["libraryMethod", "sql.Finder", "Close", "0"],
      ["libraryValueType", "os.File"],
      ["libraryMethod", "os.File", "Close", "0"],
      ["libraryValueType", "io.Other"],
      ["libraryMethod", "io.Other", "Find", "2"],
      ["libraryMethod", "io.Other", "Close", "0"],
    ]);

    expect(outcomeOf(db)).toEqual([
      {
        kind: "followed",
        iface: REPO,
        implementation: PG,
        libraryTypes: ["sql.Finder"],
      },
    ]);
    expect(resolves(db, READ)).toEqual([PG_FIND]);
    expect(db.facts("libraryImplements")).toEqual([[REPO, "sql.Finder"]]);
  });

  it("is followed under a context, read directly and through a name bound to the read", () => {
    const named = "f:250-253";
    const askedUnder = (stated: boolean): Database => {
      const db = load(GO, [["binds", named, READ]]);
      if (stated) {
        stateImplementations(db, PROGRAM);
      }
      askResolutionUnder(db, [
        [READ, NO_CONTEXT_NAME],
        [named, NO_CONTEXT_NAME],
      ]);
      return db;
    };
    const db = askedUnder(true);

    expect(comesToUnder(db, READ, NO_CONTEXT_NAME)).toEqual([PG_FIND]);
    expect(comesToUnder(db, named, NO_CONTEXT_NAME)).toEqual([PG_FIND]);
    expect(comesToUnder(askedUnder(false), named, NO_CONTEXT_NAME)).toEqual([]);
  });
});

/**
 * ```rust
 * trait Store { fn get(&self, id: u32) -> Item; }
 * struct PgStore;
 * impl Store for PgStore { fn get(&self, id: u32) -> Item { ... } }
 * struct Cache;
 * impl Cache { fn get(&self, id: u32) -> Item { ... } }
 * fn serve(store: Box<dyn Store>) { store.get(1); }
 * ```
 * A Rust type implements a trait only through an impl block, which
 * states `extends`, so the trait's methods state no parameter count.
 */
const STORE = "r:0-40";
const PG_STORE = "r:50-60";
const PG_GET = "r:100-150";

const RUST: readonly Fact[] = [
  ["objectValue", STORE],
  ["interfaceType", STORE],
  ["holdsProperty", STORE, "get", "r:10-35"],
  ["objectValue", PG_STORE],
  ["extends", PG_STORE, "r:70-75"],
  ["extendsNamed", PG_STORE, "Store"],
  ["binds", "r:70-75", STORE],
  ["func", PG_GET],
  ["holdsProperty", PG_STORE, "get", PG_GET],
  ["objectValue", "r:160-170"],
  ["func", "r:180-220"],
  ["holdsProperty", "r:160-170", "get", "r:180-220"],
  ["instanceOf", RECEIVER, STORE],
  ["readsProperty", READ, RECEIVER, "get"],
];

describe("a call through a trait object", () => {
  it("is followed into the one type with an impl block for the trait, and not into another with a method of the name", () => {
    const db = load(RUST);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: STORE, implementation: PG_STORE },
    ]);
    expect(resolves(db, READ)).toEqual([PG_GET]);
  });

  it("does not count an impl block for a type in test code", () => {
    const db = load(RUST, [
      ["objectValue", "r:300-310"],
      ["extends", "r:300-310", "r:320-325"],
      ["extendsNamed", "r:300-310", "Store"],
      ["binds", "r:320-325", STORE],
      ["typeInTests", "r:300-310"],
    ]);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: STORE, implementation: PG_STORE },
    ]);
  });

  it("runs the implementation's method and not the trait's own, which the implementation overrides", () => {
    const db = load(RUST, [["func", "r:10-35"]]);

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: STORE, implementation: PG_STORE },
    ]);
    expect(resolves(db, READ)).toEqual([PG_GET]);
  });

  it("runs the trait's default method when the implementation does not override it", () => {
    const db = load(
      RUST.filter(
        (fact) => fact[0] !== "holdsProperty" || fact[1] !== PG_STORE,
      ),
      [["func", "r:10-35"]],
    );

    expect(outcomeOf(db)).toEqual([
      { kind: "followed", iface: STORE, implementation: PG_STORE },
    ]);
    expect(resolves(db, READ)).toEqual(["r:10-35"]);
  });
});
