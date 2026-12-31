import { describe, expect, it } from "vitest";

import { astLink } from "./ast.js";
import { association, callback, classBody } from "./classBody.js";
import { examplesMissing, runExamples } from "./example.js";
import { messageSends } from "./messageSends.js";
import {
  allOf,
  anyOf,
  constructedFrom,
  declaredBy,
  handedBy,
  handedIn,
  imported,
  inherits,
  modulesOf,
  opsIn,
  readOff,
  returnedBy,
  typed,
} from "./ops.js";
import { pack } from "./pack.js";
import { sqlStatements } from "./sqlStatements.js";
import { storageCalls } from "./storage.js";
import { unitInvokes } from "./unitInvokes.js";

import type { Effect } from "@suss/behavioral-ir";
import type { StatedSlot } from "@suss/extractor";
import type {
  CallStep,
  InputRule,
  MessageSendMethod,
  ProjectSystem,
  RelatedAccess,
  SqlMethod,
  StatedInputs,
  StorageMethod,
} from "./chain.js";
import type { CallOps, ReceiverOrigin, ValueOps } from "./ops.js";

/** The container one storage effect reached, or null for anything else. */
const containerOf = (effect: Effect | undefined): string | null =>
  effect?.type === "interaction" && effect.binding?.semantics.name === "storage"
    ? effect.binding.semantics.container
    : null;

/** A call, as the ops see it, so a chain can run with no compiler here. */
function callOps(over: {
  method?: string | null;
  from?: readonly string[];
  args?: ReadonlyArray<string | null>;
  callee?: string;
  node?: unknown;
  /** The calls this one's arguments are, by position. */
  built?: Record<number, CallOps>;
  /** The call the receiver is. */
  receiver?: CallOps;
  /** What each argument's properties say, by position. */
  properties?: Record<number, Record<string, string>>;
  /** What each argument states, by position, as plain data. */
  values?: Record<number, unknown>;
  /** What each keyword argument states, by keyword, as plain data. */
  keywords?: Record<string, unknown>;
  /** The call the callee was written as. */
  writtenAs?: CallOps;
  /** Whether the callee is a bound name. */
  namedCallee?: boolean;
  /** The export the callee was imported as. */
  importedAs?: string;
  /** What a selector lambda reads, by argument position. */
  selectorReads?: Record<number, readonly string[]>;
  /** The file the call is written in. */
  file?: string;
  /** The member read the call is made on. */
  member?: CallOps;
  /** The call made on what this one returns. */
  chained?: CallOps;
}): CallOps {
  const args = over.args ?? [];
  const from = over.from ?? [];
  const values = over.values ?? {};
  const keywords = over.keywords ?? {};
  return {
    valueAt: (index) => (index in values ? valueOps(values[index]) : null),
    keywordAt: (name) => (name in keywords ? valueOps(keywords[name]) : null),
    method: () => over.method ?? null,
    receiverIsFrom: (origin: ReceiverOrigin) =>
      modulesOf(origin).some((module) => from.includes(module)),
    isFrom: (origin: ReceiverOrigin) =>
      modulesOf(origin).some((module) => from.includes(module)),
    argumentCount: () => args.length,
    nameAt: (index) => args[index] ?? null,
    calleeText: () => over.callee ?? "client.get",
    receiver: () => over.receiver ?? null,
    argument: (index) => over.built?.[index] ?? null,
    callee: () => over.writtenAs ?? null,
    namedCallee: () => over.namedCallee ?? false,
    calleeImportedAs: () => over.importedAs ?? null,
    parameterReadsAt: (index: number) => over.selectorReads?.[index] ?? null,
    file: () => over.file ?? null,
    member: () => over.member ?? null,
    chainedOn: () => over.chained ?? null,
    propertyAt: (index, property) =>
      over.properties?.[index]?.[property] ??
      (index in values
        ? (valueOps(values[index]).property(property)?.text() ?? null)
        : null),
    ast: () => over.node ?? null,
  } as CallOps;
}

/** A value, as the ops see it, from what a call would have stated. */
function valueOps(stated: unknown): ValueOps {
  const object =
    typeof stated === "object" && stated !== null && !Array.isArray(stated)
      ? (stated as Record<string, unknown>)
      : null;
  const choices = oneOf(stated);
  return {
    text: () => (typeof stated === "string" ? stated : null),
    name: () =>
      typeof stated === "string" ? stated : (choices?.spelled ?? null),
    names: (cap) =>
      choices === null || choices.oneOf.length > cap ? null : choices.oneOf,
    asArg: () =>
      typeof stated === "string" ? { kind: "string", value: stated } : null,
    flag: () => (typeof stated === "boolean" ? stated : null),
    items: () =>
      Array.isArray(stated) ? stated.map((item) => valueOps(item)) : [],
    entries: () =>
      Object.entries(object ?? {}).map(([key, value]) => ({
        key,
        value: valueOps(value),
      })),
    property: (name) =>
      object === null || !(name in object) ? null : valueOps(object[name]),
    parts: () => interpolated(stated)?.parts ?? partsOf(stated),
    holes: () => interpolated(stated)?.holes ?? [],
    interpolated: () =>
      (interpolated(stated)?.settled ?? []).map((hole) => valueOps(hole)),
  };
}

/** A value a test writes as every string it can be, and as the one name it reads as. */
interface OneOf {
  readonly oneOf: string[];
  readonly spelled: string;
}

function oneOf(stated: unknown): OneOf | null {
  const written = stated as Partial<OneOf> | null;
  return typeof written === "object" &&
    written !== null &&
    Array.isArray(written.oneOf)
    ? (written as OneOf)
    : null;
}

/** A statement a test writes as its pieces of text and what fills its holes. */
interface Interpolated {
  readonly parts: string[];
  readonly holes: (CallOps | null)[];
  /** What the source settled each hole to, for the holes it settled. */
  readonly settled?: (string | null)[];
}

/** Whether a test wrote a statement with the holes spelled out. */
function interpolated(stated: unknown): Interpolated | null {
  const written = stated as Partial<Interpolated> | null;
  const spelled =
    typeof written === "object" &&
    written !== null &&
    Array.isArray(written.parts) &&
    Array.isArray(written.holes);
  return spelled ? (written as Interpolated) : null;
}

/**
 * The text a value states, in pieces. A test writes a plain string for
 * a statement with no holes and a list of strings for one with them.
 */
function partsOf(stated: unknown): string[] | null {
  if (typeof stated === "string") {
    return [stated];
  }
  if (Array.isArray(stated) && stated.every((it) => typeof it === "string")) {
    return stated as string[];
  }
  return null;
}

/** What the properties of an object a call states are called. */
function keysIn(value: ValueOps): string[] {
  const found: string[] = [];
  for (const entry of value.entries("nothing")) {
    if (entry.key !== null) {
      found.push(entry.key);
    }
  }
  return found;
}

const READ_KEY: StorageMethod = { kind: "read", selector: { at: 0 } };
const READ_KEYS: StorageMethod = { kind: "read", selector: { from: 0 } };
const WRITE_FIELD: StorageMethod = {
  kind: "write",
  selector: { at: 0 },
  fields: { at: 1 },
};

const store = (over: { ignoringCase?: boolean } = {}) =>
  storageCalls({ system: "cassette", client: declaredBy("tapedeck") })
    .methods(
      { get: READ_KEY, mget: READ_KEYS, hset: WRITE_FIELD },
      { ignoringCase: over.ignoringCase ?? false },
    )
    .example('deck.get("side_a:1")');

const packOf = (calls: ReturnType<typeof store>) =>
  pack("tapedeck", [calls], {
    languages: ["typescript"],
    recognizedAs: "@suss/framework-tapedeck",
  });

function run(calls: ReturnType<typeof store>, ops: CallOps): Effect[] | null {
  const [recognizer] = packOf(calls).invocationRecognizers ?? [];
  if (recognizer === undefined) {
    throw new Error("the pack compiled no recognizer");
  }
  return recognizer(null, { ops });
}

describe("a storage chain", () => {
  it("emits one access for a method the table lists on the right client", () => {
    const effects = run(
      store(),
      callOps({ method: "get", from: ["tapedeck"], args: ["side_a:1"] }),
    );

    expect(effects).toEqual([
      {
        type: "interaction",
        binding: {
          transport: "cassette",
          semantics: {
            name: "storage",
            storageSystem: "cassette",
            scope: "default",
            container: "side_a:1",
            accessPath: null,
          },
          recognition: "@suss/framework-tapedeck",
        },
        callee: "client.get",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: [],
          operation: "get",
          selector: ["side_a:1"],
        },
      },
    ]);
  });

  it("leaves a method the table does not list alone", () => {
    expect(
      run(store(), callOps({ method: "ping", from: ["tapedeck"] })),
    ).toBeNull();
  });

  it("never reads a method every object inherits as one the table lists", () => {
    for (const method of ["toString", "constructor", "hasOwnProperty"]) {
      expect(run(store(), callOps({ method, from: ["tapedeck"] }))).toBeNull();
      expect(
        run(
          store({ ignoringCase: true }),
          callOps({ method, from: ["tapedeck"] }),
        ),
      ).toBeNull();
    }
  });

  it("leaves the same method on somebody else's client alone", () => {
    expect(
      run(store(), callOps({ method: "get", from: ["other"], args: ["k"] })),
    ).toBeNull();
  });

  it("takes two spellings of one method as one when the pack says to", () => {
    const effects = run(
      store({ ignoringCase: true }),
      callOps({ method: "hSet", from: ["tapedeck"], args: ["a", "b"] }),
    );

    expect(effects?.[0]).toMatchObject({
      interaction: { kind: "write", operation: "hSet", fields: ["b"] },
    });
  });

  it("reads every argument from a position on when the method takes a list", () => {
    const effects = run(
      store(),
      callOps({ method: "mget", from: ["tapedeck"], args: ["a", "b", "c"] }),
    );

    expect(effects?.[0]).toMatchObject({
      interaction: { selector: ["a", "b", "c"] },
    });
  });

  it("drops an argument nothing settles rather than inventing a name", () => {
    const effects = run(
      store(),
      callOps({ method: "mget", from: ["tapedeck"], args: ["a", null] }),
    );

    expect(effects?.[0]).toMatchObject({ interaction: { selector: ["a"] } });
  });

  it("states no container when the call reached nothing it could name", () => {
    const effects = run(
      store(),
      callOps({ method: "get", from: ["tapedeck"], args: [null] }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: null } },
      interaction: { fields: [] },
    });
    expect(effects?.[0]).not.toHaveProperty("interaction.selector");
  });

  it("matches nothing on an adapter that has not implemented the ops", () => {
    const [recognizer] = packOf(store()).invocationRecognizers ?? [];
    expect(recognizer?.(null, {})).toBeNull();
  });

  it("matches nothing where the call reaches for no method at all", () => {
    expect(run(store(), callOps({ method: null }))).toBeNull();
  });
});

describe("a call on a model's delegate", () => {
  const byProject: ProjectSystem = {
    byFile: (file) => (file.startsWith("/legacy/") ? "mysql" : null),
    otherwise: "postgresql",
  };
  const DELEGATE: CallStep = { to: "member" };
  // The selector says what the rule was handed, so the test can see it.
  const handed: InputRule = ({ container, call }) => [
    container ?? "no container",
    call.file?.() ?? "no file",
  ];
  const included = ({ input }: StatedInputs): RelatedAccess[] =>
    (input.property("include")?.entries("nothing") ?? []).flatMap((entry) =>
      entry.key === null
        ? []
        : [{ path: [entry.key], kind: "read", fields: ["*"] }],
    );
  const models = (clientAt?: CallStep[]) =>
    storageCalls({
      system: byProject,
      client: declaredBy("ormkit"),
      ...(clientAt === undefined ? {} : { clientAt }),
    })
      .methods({
        find: { kind: "read", selector: { of: { at: 0 }, by: handed } },
      })
      .container({ of: [DELEGATE], naming: "upperFirst" })
      .relations({ of: { at: 0 }, by: included })
      .example("db.user.find({})");
  const onDelegate = (file: string) =>
    callOps({
      method: "find",
      callee: "db.user.find",
      member: callOps({ method: "user", from: ["ormkit"] }),
      values: { 0: { include: { posts: true } } },
      file,
    });

  const interactionsOf = (effects: Effect[] | null) =>
    (effects ?? []).map((effect) =>
      effect.type === "interaction" ? effect.interaction : null,
    );

  it("asks about the client one member read along, and names the model after the member", () => {
    const effects = run(models([DELEGATE]), onDelegate("/legacy/users.ts"));

    expect(effects).toMatchObject([
      { binding: { semantics: { storageSystem: "mysql", container: "User" } } },
      { binding: { semantics: { storageSystem: "mysql", container: "User" } } },
    ]);
    expect(interactionsOf(effects)).toEqual([
      {
        class: "storage-access",
        kind: "read",
        fields: [],
        operation: "find",
        selector: ["User", "/legacy/users.ts"],
      },
      {
        class: "storage-access",
        kind: "read",
        fields: ["*"],
        operation: "find",
        relationPath: ["posts"],
      },
    ]);
    expect(Object.keys(interactionsOf(effects)[1] ?? {})).toEqual([
      "class",
      "kind",
      "fields",
      "operation",
      "relationPath",
    ]);
  });

  it("binds a call whose project says nothing to the store the pack falls back to", () => {
    expect(run(models([DELEGATE]), onDelegate("/app/users.ts"))).toMatchObject([
      { binding: { semantics: { storageSystem: "postgresql" } } },
      { binding: { semantics: { storageSystem: "postgresql" } } },
    ]);
  });

  it("matches nothing when the chain asks about the receiver of the call in hand", () => {
    expect(run(models(), onDelegate("/app/users.ts"))).toBeNull();
  });

  it("matches nothing when the call is not made on a member read", () => {
    const bare = callOps({ method: "find", from: ["ormkit"], file: "/a.ts" });

    expect(run(models([DELEGATE]), bare)).toBeNull();
  });

  it("keeps the member's name as written when the link gives no naming, and has no container when the call is made on no member", () => {
    const asWritten = storageCalls({
      system: "postgresql",
      client: declaredBy("ormkit"),
    })
      .methods({ find: { kind: "read" } })
      .container({ of: [DELEGATE] });
    const onMember = callOps({
      method: "find",
      from: ["ormkit"],
      member: callOps({ method: "user" }),
    });

    expect(run(asWritten, onMember)).toMatchObject([
      { binding: { semantics: { container: "user" } } },
    ]);
    expect(
      run(asWritten, callOps({ method: "find", from: ["ormkit"] })),
    ).toMatchObject([{ binding: { semantics: { container: null } } }]);
  });

  it("gates on the modules a base and a handing call come from, and reads a bare call through either", () => {
    const BASE = inherits({ from: ["ormkit"], named: ["Client"] });
    const HANDED = handedBy("run", declaredBy("txkit"), { parameter: 0 });
    const bare = (client: ReceiverOrigin) =>
      storageCalls({ system: "postgresql", client }).calls({
        kind: "read",
        fields: ["*"],
      });
    const called = (from: string) =>
      callOps({
        callee: "useDb",
        namedCallee: true,
        writtenAs: callOps({ from: [from] }),
      });

    expect(packOf(bare(anyOf(BASE, HANDED))).requiresImport).toEqual([
      "ormkit",
      "txkit",
    ]);
    expect(run(bare(BASE), called("ormkit"))).toHaveLength(1);
    expect(run(bare(HANDED), called("txkit"))).toHaveLength(1);
    expect(run(bare(BASE), called("txkit"))).toBeNull();
  });

  it("goes by the store it falls back to, as the pack's wire and in the health report", () => {
    const assembled = pack("ormkit", [models([DELEGATE])], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-ormkit",
    });

    expect(assembled.protocol).toBe("postgresql");
    expect(assembled.declarations?.declarations).toMatchObject([
      {
        name: "postgresql",
        dataLinks: 3,
        functionLinks: ["relations", "selector", "system"],
      },
    ]);
  });
});

describe("a namespace the call says rather than the pack", () => {
  it("records the scope the call reached", () => {
    const effects = run(
      store().scope({ at: 1 }),
      callOps({
        method: "get",
        from: ["tapedeck"],
        args: ["side_a:1", "archive"],
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { scope: "archive" } },
    });
  });

  it("keeps the pack's own scope where the call names none", () => {
    const effects = run(
      store().scope({ at: 1 }),
      callOps({ method: "get", from: ["tapedeck"], args: ["side_a:1"] }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { scope: "default" } },
    });
  });
});

describe("a container written the way a statement writes a table", () => {
  const tables = store().container({ at: 0 }, { qualified: true });

  it("takes the part before the table as the scope", () => {
    expect(
      run(
        tables,
        callOps({ method: "get", from: ["tapedeck"], args: ["archive.tapes"] }),
      )?.[0],
    ).toMatchObject({
      binding: { semantics: { scope: "archive", container: "tapes" } },
    });
  });

  it("records no access when the name does not settle", () => {
    expect(
      run(tables, callOps({ method: "get", from: ["tapedeck"], args: [null] })),
    ).toBeNull();
  });
});

describe("a container the call can state in more than one place", () => {
  // On a shelf the first argument is a file, and on the deck itself it is
  // the shelf, so the shelf the chain reached is tried first.
  const SHELF: CallStep = { to: "receiver", method: "shelf" };
  const shelved = store().container([{ of: [SHELF], at: 0 }, { at: 0 }], {
    qualified: true,
  });
  const onShelf = (shelf: string | null, given: string | null) =>
    callOps({
      method: "get",
      from: ["tapedeck"],
      args: [given],
      receiver: callOps({ method: "shelf", args: [shelf] }),
    });

  it("takes the first pick that reaches a name", () => {
    expect(
      run(shelved, onShelf("archive.tapes", "gs://exports/tapes.json"))?.[0],
    ).toMatchObject({
      binding: { semantics: { scope: "archive", container: "tapes" } },
    });
  });

  it("falls to the next pick where the first reaches nothing", () => {
    expect(
      run(
        shelved,
        callOps({ method: "get", from: ["tapedeck"], args: ["archive.reels"] }),
      )?.[0],
    ).toMatchObject({
      binding: { semantics: { scope: "archive", container: "reels" } },
    });
    expect(run(shelved, onShelf(null, "archive.reels"))?.[0]).toMatchObject({
      binding: { semantics: { container: "reels" } },
    });
  });

  it("records no access when no pick settles", () => {
    expect(run(shelved, onShelf(null, null))).toBeNull();
  });

  it("tries the picks in order for a name that is not qualified", () => {
    const either = store().container([{ at: 1 }, { at: 0 }]);

    expect(
      containerOf(
        run(
          either,
          callOps({ method: "get", from: ["tapedeck"], args: ["a", "b"] }),
        )?.[0],
      ),
    ).toBe("b");
    expect(
      containerOf(
        run(
          either,
          callOps({ method: "get", from: ["tapedeck"], args: ["a", null] }),
        )?.[0],
      ),
    ).toBe("a");
  });
});

describe("an argument passed under a keyword, or inside an object", () => {
  const byKeyword = store().container({ at: 0, keyword: "table" });

  it("reads the keyword when the call passes it there, and the position when it does not", () => {
    const keyword = run(
      byKeyword,
      callOps({ method: "get", from: ["tapedeck"], keywords: { table: "a" } }),
    );
    const position = run(
      byKeyword,
      callOps({ method: "get", from: ["tapedeck"], values: { 0: "b" } }),
    );

    expect([containerOf(keyword?.[0]), containerOf(position?.[0])]).toEqual([
      "a",
      "b",
    ]);
  });

  it("tries a keyword argument's properties in order", () => {
    const spec = store().container({
      at: 0,
      keyword: "spec",
      property: ["table", "view"],
    });
    const containerUnder = (stated: unknown) =>
      containerOf(
        run(
          spec,
          callOps({
            method: "get",
            from: ["tapedeck"],
            keywords: { spec: stated },
          }),
        )?.[0],
      );

    expect([
      containerUnder({ view: "reels" }),
      containerUnder({ other: "reels" }),
    ]).toEqual(["reels", null]);
  });

  it("reads down the path of keys a pick gives", () => {
    const nested = store().container({ at: 0, path: ["job", "table"] });
    const found = run(
      nested,
      callOps({
        method: "get",
        from: ["tapedeck"],
        values: { 0: { job: { table: "reels" } } },
      }),
    );
    const missing = run(
      nested,
      callOps({
        method: "get",
        from: ["tapedeck"],
        values: { 0: { copy: { table: "reels" } } },
      }),
    );

    expect([containerOf(found?.[0]), containerOf(missing?.[0])]).toEqual([
      "reels",
      null,
    ]);
  });
});

describe("a container rule the pack wrote itself", () => {
  const withNamespace = store().container((selector) => {
    const [first] = selector;
    return first?.split(":")[0] ?? null;
  });

  it("decides the container from the names the call reached", () => {
    const effects = run(
      withNamespace,
      callOps({ method: "get", from: ["tapedeck"], args: ["side_a:1"] }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "side_a" } },
    });
  });

  it("prices the chain: one link written as code, the rest data", () => {
    expect(packOf(withNamespace).declarations).toEqual({
      declarations: [
        {
          name: "cassette",
          dataLinks: 2,
          functionLinks: ["container"],
          astLinks: [],
          example: 'deck.get("side_a:1")',
        },
      ],
    });
  });
});

describe("the escape to the raw syntax tree", () => {
  const reading = store().container(
    astLink((node: unknown, _selector: readonly string[]) => String(node)),
  );

  it("hands the link the adapter's own node", () => {
    const effects = run(
      reading,
      callOps({
        method: "get",
        from: ["tapedeck"],
        args: ["k"],
        node: "the node",
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "the node" } },
    });
  });

  it("reports the link, so the escape is never quiet", () => {
    expect(packOf(reading).declarations?.declarations[0]).toMatchObject({
      functionLinks: ["container"],
      astLinks: ["container"],
    });
  });
});

describe("the pack a chain assembles into", () => {
  it("gates on the modules the client came from and takes the wire as protocol", () => {
    expect(packOf(store())).toMatchObject({
      name: "tapedeck",
      protocol: "cassette",
      languages: ["typescript"],
      requiresImport: ["tapedeck"],
      discovery: [],
      terminals: [],
    });
  });

  it("takes the wire over the store's own name when the pack states one", () => {
    const overWire = storageCalls({
      system: "cassette",
      transport: "reel",
      client: constructedFrom("tapedeck"),
      scope: "b_side",
      unsettledName: "nothing",
    }).methods({ get: READ_KEY });

    expect(packOf(overWire).protocol).toBe("reel");
    expect(
      run(
        overWire,
        callOps({ method: "get", from: ["tapedeck"], args: ["k"] }),
      )?.[0],
    ).toMatchObject({ binding: { transport: "reel" } });
  });

  it("stamps a version when the pack states one", () => {
    const stamped = pack("tapedeck", [store()], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
      version: "1.2.3",
    });

    expect(stamped.version).toBe("1.2.3");
    expect(packOf(store()).version).toBeUndefined();
  });

  it("refuses a pack whose chains reach two different wires", () => {
    const other = storageCalls({
      system: "reel",
      client: declaredBy("tapedeck"),
    }).methods({ get: READ_KEY });

    expect(() =>
      pack("tapedeck", [store(), other], {
        languages: ["typescript"],
        recognizedAs: "@suss/framework-tapedeck",
      }),
    ).toThrow("split it into one pack per wire");
  });
});

describe("the example every declaration states", () => {
  it("runs each one and hands back what it produced", () => {
    const ran = runExamples(packOf(store()), (code) => [
      { type: "invocation", callee: code } as unknown as Effect,
    ]);

    expect(ran).toEqual([
      {
        match: "cassette",
        example: 'deck.get("side_a:1")',
        effects: [{ type: "invocation", callee: 'deck.get("side_a:1")' }],
      },
    ]);
  });

  it("says which declarations state none, and runs nothing for them", () => {
    const bare = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    });
    const built = packOf(bare.methods({ get: READ_KEY }) as never);

    expect(examplesMissing(built)).toEqual(["cassette"]);
    expect(runExamples(built, () => [])).toEqual([]);
    expect(examplesMissing(packOf(store()))).toEqual([]);
  });

  it("says nothing about a pack that declared nothing", () => {
    expect(examplesMissing({ name: "x" } as never)).toEqual([]);
  });
});

describe("a chain about the command a call was handed", () => {
  const commandCalls = storageCalls({
    system: "cassette",
    client: constructedFrom("tapedeck"),
  })
    .about({ to: "argument", at: { from: 0 } })
    .methods({
      PlaySideCommand: {
        kind: "read",
        selector: { at: 0, property: ["Track"] },
      },
    })
    .container({ at: 0, property: ["Side"] })
    .example('deck.send(new PlaySideCommand({ Side: "a", Track: "1" }))');

  const command = callOps({
    callee: "PlaySideCommand",
    from: ["tapedeck"],
    args: [null],
    properties: { 0: { Side: "a", Track: "1" } },
  });

  it("reads the operation off the command and the rest out of its inputs", () => {
    const effects = run(
      commandCalls,
      callOps({
        method: "send",
        callee: "deck.send",
        args: [null],
        built: { 0: command },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "a" } },
      callee: "deck.send",
      interaction: { operation: "PlaySideCommand", selector: ["1"] },
    });
  });

  it("takes the command wherever the call passes it", () => {
    const effects = run(
      commandCalls,
      callOps({
        method: "sign",
        args: [null, null],
        built: { 1: command },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      interaction: { operation: "PlaySideCommand" },
    });
  });

  it("leaves a call whose arguments are no command it knows alone", () => {
    expect(
      run(commandCalls, callOps({ method: "send", args: [null] })),
    ).toBeNull();
  });

  it("stops on the argument the step says the library built", () => {
    const guarded = storageCalls({ system: "cassette" })
      .about({
        to: "argument",
        at: { from: 0 },
        origin: constructedFrom("tapedeck"),
      })
      .methods({ PlaySideCommand: { kind: "read" } })
      .container({ at: 0, property: ["Side"] });
    const ours = callOps({ callee: "PlaySideCommand", args: [null] });

    const sending = (built: Record<number, CallOps>) =>
      run(guarded, callOps({ method: "send", args: [null, null], built }));

    expect(sending({ 0: ours, 1: command })).toMatchObject([
      { binding: { semantics: { container: "a" } } },
    ]);
    expect(sending({ 0: ours })).toBeNull();
  });

  /** The ops for a `send` that record what the chain said and read, in order. */
  function listening(): { ops: CallOps; heard: string[] } {
    const heard: string[] = [];
    const ops = callOps({ method: "send", args: [null, null] });
    Object.assign(ops, {
      readingArguments: (first: number, last?: number) => {
        heard.push(`reading ${first} to ${last ?? "the end"}`);
      },
      argument: (index: number) => {
        heard.push(`argument ${index}`);
        return index === 0 ? command : null;
      },
    });
    return { ops, heard };
  }

  it("says which arguments it will read before it reads the first", () => {
    const { ops, heard } = listening();
    run(commandCalls, ops);
    expect(heard.slice(0, 2)).toEqual(["reading 0 to the end", "argument 0"]);
  });

  it("says one position for a step that reads one", () => {
    const second = storageCalls({ system: "cassette" })
      .about({ to: "argument", at: 1 })
      .methods({ PlaySideCommand: { kind: "read" } });
    const { ops, heard } = listening();
    run(second, ops);
    expect(heard[0]).toBe("reading 1 to 1");
  });

  it("says nothing for a chain about the call in hand", () => {
    const { ops, heard } = listening();
    run(store(), ops);
    expect(heard).toEqual([]);
  });

  it("gates on the module a step says the command came from", () => {
    const guarded = storageCalls({ system: "cassette" })
      .about({
        to: "argument",
        at: 0,
        origin: constructedFrom("tapedeck"),
      })
      .methods({ PlaySideCommand: { kind: "read" } });

    expect(packOf(guarded).requiresImport).toEqual(["tapedeck"]);
  });
});

describe("the receivers a chain says it will ask about", () => {
  /** What the chain announced at one `get` call, as the methods it names. */
  function announcedAt(chain: ReturnType<typeof store>) {
    const announced: string[][] = [];
    const ops = callOps({ method: "get", args: ["a"], from: ["tapedeck"] });
    Object.assign(ops, {
      readingReceivers: (methods: ReadonlySet<string>) => {
        announced.push([...methods]);
      },
    });
    run(chain, ops);
    return announced;
  }

  it("says which methods it asks about for a client made from a module", () => {
    const made = storageCalls({
      system: "cassette",
      client: constructedFrom("tapedeck"),
    }).methods({ get: { kind: "read" }, put: { kind: "write" } });

    expect(announcedAt(made)).toEqual([["get", "put"]]);
  });

  it("says nothing for a table that ignores case", () => {
    const anyCase = storageCalls({
      system: "cassette",
      client: constructedFrom("tapedeck"),
    }).methods({ get: { kind: "read" } }, { ignoringCase: true });

    expect(announcedAt(anyCase)).toEqual([]);
  });

  it("says nothing for a client pinned down by where its method is declared", () => {
    const declared = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    }).methods({ get: { kind: "read" } });

    expect(announcedAt(declared)).toEqual([]);
  });
});

describe("a chain read back up its receivers", () => {
  const side = callOps({ method: "side", args: ["a"] });
  const track = callOps({ method: "track", args: ["1"], receiver: side });

  const chainCalls = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  })
    .methods({
      play: {
        kind: "read",
        selector: { of: [{ to: "receiver", method: "track" }], at: 0 },
      },
    })
    .container({ of: [{ to: "receiver", method: "side" }], at: 0 })
    .example('deck.side("a").track("1").play()');

  it("finds each hop by the method it calls, however far back it is", () => {
    const effects = run(
      chainCalls,
      callOps({ method: "play", from: ["tapedeck"], receiver: track }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "a" } },
      interaction: { operation: "play", selector: ["1"] },
    });
  });

  it("gives up on a receiver that comes back round to itself", () => {
    const loop = { ops: null as CallOps | null };
    const circular = callOps({ method: "wound", args: ["x"] });
    Object.assign(circular, { receiver: () => loop.ops });
    loop.ops = circular;

    const effects = run(
      chainCalls,
      callOps({ method: "play", from: ["tapedeck"], receiver: circular }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: null } },
    });
  });

  it("finds a hop more than eight receivers back", () => {
    let receiver = side;
    for (let filter = 0; filter < 10; filter += 1) {
      receiver = callOps({ method: "skip", receiver });
    }
    const far = callOps({ method: "track", args: ["1"], receiver });

    const effects = run(
      chainCalls,
      callOps({ method: "play", from: ["tapedeck"], receiver: far }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "a" } },
      interaction: { selector: ["1"] },
    });
  });

  it("stops at a call it has passed, when each hop hands back new ops for it", () => {
    // Fact ops build new ops on every hop, so only the site says that
    // `x.next()` after `x = x.next()` has come round again.
    let hops = 0;
    const next = (): CallOps => {
      hops += 1;
      if (hops > 100) {
        throw new Error("the walk did not stop");
      }
      return Object.assign(callOps({ method: "next" }), {
        site: () => "x.next()",
        receiver: next,
      });
    };

    const effects = run(
      chainCalls,
      callOps({ method: "play", from: ["tapedeck"], receiver: next() }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: null } },
    });
  });
});

describe("a chain read out along the calls chained on a result", () => {
  // `records.update(users).set({ name }).returning().where(cond)`, where
  // the condition reads `id` off `users`.
  const condition: ValueOps = {
    ...valueOps("cond"),
    readsOff: (object) => (object.text() === "users" ? ["id"] : []),
  };
  const where = { ...callOps({ method: "where" }), valueAt: () => condition };
  const returning = callOps({ method: "returning", chained: where });
  const set = callOps({
    method: "set",
    values: { 0: { name: "x" } },
    chained: returning,
  });
  const update = (chained: CallOps | undefined) =>
    callOps({
      method: "update",
      from: ["qb"],
      args: ["users"],
      values: { 0: "users" },
      ...(chained === undefined ? {} : { chained }),
    });

  const updates = storageCalls({
    system: "warehouse",
    client: declaredBy("qb"),
    unsettledName: "nothing",
  })
    .methods({
      update: {
        kind: "write",
        fields: {
          keysOf: { of: [{ to: "chained", method: "set" }], at: 0 },
          otherwise: ["*"],
        },
        selector: {
          fieldsRead: { of: [{ to: "chained", method: "where" }], at: 0 },
          off: { at: 0 },
        },
      },
    })
    .container({ at: 0 })
    .example("records.update(users).set({ name }).where(eq(users.id, id))");

  it("reads the fields off the nearest `.set` and the columns off the nearest `.where`, however far out", () => {
    expect(run(updates, update(set))?.[0]).toMatchObject({
      binding: { semantics: { container: "users" } },
      interaction: { fields: ["name"], operation: "update", selector: ["id"] },
    });
  });

  it("reads what the pick says otherwise, and no selector, for a call nothing is chained on", () => {
    const effect = run(updates, update(undefined))?.[0];

    expect(effect).toMatchObject({ interaction: { fields: ["*"] } });
    expect(
      effect?.type === "interaction" && effect.interaction,
    ).not.toHaveProperty("selector");
  });

  it("reads the columns off a `.where` more than eight calls out", () => {
    let chained: CallOps = where;
    for (let join = 0; join < 10; join += 1) {
      chained = callOps({ method: "leftJoin", chained });
    }

    expect(run(updates, update(chained))?.[0]).toMatchObject({
      interaction: { fields: ["*"], selector: ["id"] },
    });
  });

  it("gives up on a call chained back round onto itself", () => {
    const loop = callOps({ method: "again" });
    Object.assign(loop, { chainedOn: () => loop });

    expect(run(updates, update(loop))?.[0]).toMatchObject({
      interaction: { fields: ["*"] },
    });
  });

  it("prices both picks as data", () => {
    expect(packOf(updates).declarations?.declarations).toMatchObject([
      { dataLinks: 3, functionLinks: [], astLinks: [] },
    ]);
  });
});

describe("the keys an object states", () => {
  const writes = storageCalls({ system: "warehouse", client: declaredBy("qb") })
    .methods({
      putAll: { kind: "write", fields: { keysOf: { at: 0 } } },
      find: {
        kind: "read",
        fields: {
          keysOf: { at: 0 },
          under: ["columns", "with"],
          otherwise: ["*"],
        },
      },
    })
    .example("records.putAll([{ a: 1 }, { b: 2 }])");
  const fieldsOf = (method: string, stated?: unknown) =>
    run(
      writes,
      callOps({
        method,
        from: ["qb"],
        ...(stated === undefined ? {} : { values: { 0: stated } }),
      }),
    )?.[0];

  it("reads every object in a list, each key once in the order first written", () => {
    expect(fieldsOf("putAll", [{ a: 1 }, { b: 2, a: 3 }])).toMatchObject({
      interaction: { fields: ["a", "b"] },
    });
  });

  it("reads the objects under the properties it lists, in that order, and nothing else", () => {
    expect(
      fieldsOf("find", {
        where: { x: 1 },
        with: { orders: true },
        columns: { id: true },
      }),
    ).toMatchObject({ interaction: { fields: ["id", "orders"] } });
  });

  it("reads what the pick says otherwise for a call that states no keys", () => {
    expect(fieldsOf("find", {})).toMatchObject({
      interaction: { fields: ["*"] },
    });
    expect(fieldsOf("find")).toMatchObject({ interaction: { fields: ["*"] } });
    expect(fieldsOf("putAll")).toMatchObject({ interaction: { fields: [] } });
  });
});

describe("a chain about the receiver, read at one method only", () => {
  // `q.select().from(users)`: the select call says the operation and is
  // made on the client, and `.from` has the table.
  const selects = storageCalls({
    system: "warehouse",
    client: declaredBy("qb"),
    unsettledName: "nothing",
  })
    .about({ to: "receiver" }, { calledAs: ["from"] })
    .methods({ select: { kind: "read", fields: ["*"] } })
    .container({ of: [{ to: "chained", method: "from" }], at: 0 })
    .example("q.select().from(users)");
  const select = callOps({ method: "select", from: ["qb"] });
  const onSelect = (method: string) =>
    callOps({
      method,
      args: ["users"],
      receiver: select,
      callee: `q.select().${method}`,
    });

  it("reads the subject's operation, the call in hand's callee, and the table off `.from`", () => {
    expect(run(selects, onSelect("from"))).toMatchObject([
      {
        callee: "q.select().from",
        binding: { semantics: { container: "users" } },
        interaction: { operation: "select" },
      },
    ]);
  });

  it("comes back out to the call in hand when the subject's result was kept in a name", () => {
    // The fake select has nothing chained on it, as a select stored in a
    // name has none in the facts, and the walk still finds `.from`.
    expect(select.chainedOn?.()).toBeNull();
    expect(run(selects, onSelect("from"))?.[0]).toMatchObject({
      binding: { semantics: { container: "users" } },
    });
  });

  it("turns down any other call made on the subject before it asks about the receiver", () => {
    let asked = 0;
    const toSql = {
      ...onSelect("toSQL"),
      receiver: () => {
        asked += 1;
        return select;
      },
    };

    expect(run(selects, toSql)).toBeNull();
    expect(asked).toBe(0);
  });

  it("keeps the options out of the steps it records", () => {
    expect(selects.declared.links).toContainEqual({
      asks: "subject",
      of: [{ to: "receiver" }],
      calledAs: ["from"],
    });
  });
});

describe("a step that requires where the call it reaches came from", () => {
  const reads = storageCalls({ system: "warehouse", client: declaredBy("qb") })
    .methods({ findMany: { kind: "read" } })
    .container({
      of: [{ to: "receiver", origin: constructedFrom("tables") }],
      at: 0,
    })
    .example("table.findMany()");
  const findOn = (from: string) =>
    callOps({
      method: "findMany",
      from: ["qb"],
      receiver: callOps({ method: "table", from: [from], args: ["orders"] }),
    });

  it("reaches the receiver when it came from the origin", () => {
    expect(run(reads, findOn("tables"))?.[0]).toMatchObject({
      binding: { semantics: { container: "orders" } },
    });
  });

  it("reaches nothing when the receiver was made elsewhere", () => {
    expect(run(reads, findOn("elsewhere"))?.[0]).toMatchObject({
      binding: { semantics: { container: null } },
    });
  });
});

describe("a member step that requires the member's name", () => {
  const queries = storageCalls({
    system: "warehouse",
    client: declaredBy("qb"),
    clientAt: [{ to: "member" }, { to: "member", named: "query" }],
  })
    .methods({ findMany: { kind: "read" } })
    .example("db.query.users.findMany()");
  const findThrough = (middle: string) =>
    callOps({
      method: "findMany",
      member: callOps({
        method: "users",
        member: callOps({ method: middle, from: ["qb"] }),
      }),
    });

  it("asks about the client past a member read under that name", () => {
    expect(run(queries, findThrough("query"))).toHaveLength(1);
  });

  it("matches nothing past a member read under another name", () => {
    expect(run(queries, findThrough("tables"))).toBeNull();
  });
});

describe("a method the caller says which way round it goes", () => {
  const signing = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  }).methods({
    sign: {
      kind: {
        asks: { at: 0, property: ["action"] },
        means: { write: "write" },
        otherwise: "read",
      },
    },
  });

  it("takes the kind from what the call asked for", () => {
    const effects = run(
      signing,
      callOps({
        method: "sign",
        from: ["tapedeck"],
        args: [null],
        properties: { 0: { action: "write" } },
      }),
    );

    expect(effects?.[0]).toMatchObject({ interaction: { kind: "write" } });
  });

  it("falls back to what the library does when the call says nothing", () => {
    const effects = run(
      signing,
      callOps({ method: "sign", from: ["tapedeck"], args: [null] }),
    );

    expect(effects?.[0]).toMatchObject({ interaction: { kind: "read" } });
  });
});

/**
 * The four things a call against one request object needs, which a
 * chain of picks over positional arguments could not state.
 */
describe("a call that states one request object", () => {
  const requests = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  })
    .methods({
      play: {
        kind: "read",
        fields: ({ input, entry }) =>
          (entry ?? input).property("Tracks")?.text()?.split(",") ?? [],
      },
    })
    .input({ at: 0 })
    .container({ at: 0, property: ["Side"] })
    .accessPath({ at: 0, property: ["Order"] })
    .containersIn({ at: 0, property: ["Sides"] });

  const playing = (values: Record<number, unknown>) =>
    run(requests, callOps({ method: "play", from: ["tapedeck"], values }));

  it("records the way in the call took as the access path", () => {
    const effects = playing({
      0: { Side: "a", Order: "shuffled", Tracks: "one,two" },
    });

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "a", accessPath: "shuffled" } },
      interaction: { fields: ["one", "two"] },
    });
  });

  it("gives one access per entry of a map of the containers it reached", () => {
    const effects = playing({
      0: { Sides: { a: { Tracks: "one" }, b: { Tracks: "two" } } },
    });

    expect(effects).toHaveLength(2);
    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "a" } },
      interaction: { fields: ["one"] },
    });
    expect(effects?.[1]).toMatchObject({
      binding: { semantics: { container: "b" } },
      interaction: { fields: ["two"] },
    });
  });

  it("leaves a call that states no request alone", () => {
    expect(playing({})).toBeNull();
  });

  describe("and states the containers as a list of names", () => {
    const byName = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    })
      .methods({ play: { kind: "read" } })
      .containersIn({ at: 0, property: ["Sides"] }, { each: "name" });

    const playing = (values: Record<number, unknown>) =>
      run(byName, callOps({ method: "play", from: ["tapedeck"], values }));

    it("gives one access per name", () => {
      const effects = playing({ 0: { Sides: ["a", "b"] } });

      expect(effects).toHaveLength(2);
      expect(effects?.map((e) => containerOf(e))).toEqual(["a", "b"]);
    });

    it("records one access with no container when it cannot read the list", () => {
      const effects = playing({ 0: { Sides: true } });

      expect(effects).toHaveLength(1);
      expect(containerOf(effects?.[0])).toBeNull();
    });
  });

  it("prices the rule the pack wrote over the request", () => {
    expect(packOf(requests).declarations?.declarations[0]).toMatchObject({
      dataLinks: 6,
      functionLinks: ["fields"],
      astLinks: [],
    });
  });
});

/**
 * What a library that spreads one call over several arguments needs. A
 * rule pointed at the value it reads covers it, and a method whose own
 * name settles the answer states it outright.
 */
describe("a rule that says which value it reads", () => {
  const listing = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  }).methods({
    play: {
      kind: "read",
      selector: { of: { at: 0 }, by: ({ input }) => keysIn(input) },
      fields: { of: { at: 1 }, by: ({ input }) => keysIn(input) },
    },
    erase: { kind: "write", selector: ["*"], fields: ["*"] },
    scan: {
      kind: "read",
      fields: {
        of: { at: 0 },
        by: ({ input }) => [
          ...(input.text() === null ? [] : ["text"]),
          ...(input.name("nothing") === null ? [] : ["name"]),
          ...(input.asArg() === null ? [] : ["asArg"]),
          ...(input.flag() === null ? [] : ["flag"]),
          ...(input.parts() === null ? [] : ["parts"]),
          ...input.holes().map(() => "hole"),
          ...(input.property("side") === null ? [] : ["property"]),
          ...input.items().map(() => "item"),
          ...input.entries("nothing").map(() => "entry"),
        ],
      },
    },
  });

  const playing = (values: Record<number, unknown>) =>
    run(listing, callOps({ method: "play", from: ["tapedeck"], values }));

  it("reads one argument for the selector and the next for the fields", () => {
    const effects = playing({ 0: { side: "a" }, 1: { title: 1 } });

    expect(effects?.[0]).toMatchObject({
      interaction: { selector: ["side"], fields: ["title"] },
    });
  });

  it("runs the rule anyway when the call passed nothing there", () => {
    const effects = playing({ 0: { side: "a" } });

    expect(effects?.[0]).toMatchObject({
      interaction: { selector: ["side"], fields: [] },
    });
  });

  it("gives a rule a value that states nothing, whatever it asks", () => {
    const effects = run(
      listing,
      callOps({ method: "scan", from: ["tapedeck"] }),
    );

    expect(effects?.[0]).toMatchObject({ interaction: { fields: [] } });
  });

  it("takes the answer a method states outright", () => {
    const effects = run(
      listing,
      callOps({ method: "erase", from: ["tapedeck"] }),
    );

    expect(effects?.[0]).toMatchObject({
      interaction: { selector: ["*"], fields: ["*"] },
    });
  });

  it("prices a rule pointed at a value the way it prices any other", () => {
    expect(packOf(listing).declarations?.declarations[0]).toMatchObject({
      dataLinks: 2,
      functionLinks: ["selector", "fields"],
      astLinks: [],
    });
  });
});

/** Each slot an effect stated, as `slot name=text of the value`. */
function slotsStated(
  calls: ReturnType<typeof store> | ReturnType<typeof queries>,
  ops: CallOps,
  runner: (calls: never, ops: CallOps) => Effect[] | null,
): string[] {
  const said: string[] = [];
  const listening = {
    ...ops,
    statesSlots: (_effect: Effect, slots: readonly StatedSlot[]) => {
      for (const one of slots) {
        said.push(`${one.slot} ${one.name}=${one.value.text()}`);
      }
    },
  } as CallOps;
  runner(calls as never, listening);
  return said;
}

describe("the value a call states for each column", () => {
  const listing = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  }).methods({
    play: {
      kind: "read",
      selector: { of: { at: 0 }, by: ({ input }) => keysIn(input) },
      fields: ["title"],
    },
    record: {
      kind: "write",
      fields: {
        of: { at: 0 },
        by: ({ input }) =>
          input.property("side") === null ? [] : ["side", "missing"],
      },
    },
  });

  it("gives each column the rule reported the value it read under that name", () => {
    expect(
      slotsStated(
        listing,
        callOps({
          method: "play",
          from: ["tapedeck"],
          values: { 0: { side: "a", owner: "b" } },
        }),
        run as never,
      ),
    ).toEqual(["selector side=a", "selector owner=b"]);
  });

  it("says nothing of a column the rule never read a value for", () => {
    expect(
      slotsStated(
        listing,
        callOps({
          method: "record",
          from: ["tapedeck"],
          values: { 0: { side: "a" } },
        }),
        run as never,
      ),
    ).toEqual(["field side=a"]);
  });

  it("asks nothing of the rule's values when nobody listens", () => {
    const effects = run(
      listing,
      callOps({
        method: "play",
        from: ["tapedeck"],
        values: { 0: { side: "a" } },
      }),
    );
    expect(effects?.[0]).toMatchObject({ interaction: { selector: ["side"] } });
  });

  it("answers every other question the rule asks the way the value does", () => {
    const asked: unknown[][] = [];
    const inspecting = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    }).methods({
      label: {
        kind: "read",
        selector: {
          of: { at: 0 },
          by: ({ input }) => {
            asked.push([
              input.text(),
              input.name("nothing"),
              input.names?.(3),
              input.flag(),
              input.asArg(),
              input.parts(),
              input.holes(),
              input.interpolated?.().length,
              input.items().length,
              input.property("absent"),
              input.property("side")?.text(),
              input.property("side")?.text(),
              input.property("tracks")?.items()[0]?.text(),
            ]);
            return [];
          },
        },
      },
    });
    const ops = callOps({
      method: "label",
      from: ["tapedeck"],
      values: { 0: { side: "a", tracks: ["one"] } },
    });

    slotsStated(inspecting, ops, run as never);
    run(inspecting, ops);

    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual(asked[1]);
  });

  it("passes a rule the optional members the value has, and notes a read through them", () => {
    const asked: unknown[][] = [];
    const reaching = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    }).methods({
      label: {
        kind: "read",
        selector: {
          of: { at: 0 },
          by: ({ input }) => {
            asked.push([
              input.evaluated?.(),
              input.object?.()?.property("side")?.text(),
              input.function?.()?.text(),
              input.source?.(),
              input.form?.(),
              input.ownProperty?.("owner")?.text(),
              input.ownProperty?.("missing"),
              input.importedFrom?.(),
              input.encoded?.()?.codec,
              input.encoded?.()?.value.text(),
              input.shape?.(),
              input.readsOff?.(valueOps("tape")),
            ]);
            return ["side", "owner"];
          },
        },
      },
    });
    const side = valueOps("a");
    const owner = valueOps("b");
    const record = valueOps({ side: "a" });
    const full: ValueOps = {
      ...valueOps({ side: "a", owner: "b" }),
      evaluated: () => 7,
      object: () => ({ ...record, property: () => side }),
      function: () => valueOps("handler"),
      source: () => "tape",
      form: () => "name",
      ownProperty: (name) => (name === "owner" ? owner : null),
      importedFrom: () => "./tapes",
      encoded: () => ({ codec: "json", value: valueOps("inner") }),
      shape: () => ({ type: "text" }),
      readsOff: (object) => [`side of ${object.text()}`],
    };
    const ops = callOps({ method: "label", from: ["tapedeck"] });
    const handing = (value: ValueOps): CallOps => ({
      ...ops,
      valueAt: () => value,
    });

    expect(slotsStated(reaching, handing(full), run as never)).toEqual([
      "selector side=a",
      "selector owner=b",
    ]);
    const bare = valueOps("plain");
    slotsStated(reaching, handing(bare), run as never);

    expect(asked).toEqual([
      [
        7,
        "a",
        "handler",
        "tape",
        "name",
        "b",
        null,
        "./tapes",
        "json",
        "inner",
        { type: "text" },
        ["side of tape"],
      ],
      Array(12).fill(undefined),
    ]);
  });
});

describe("the slots a chain declares", () => {
  const keysUnder =
    (...keys: string[]): InputRule =>
    ({ input }) =>
      keys.flatMap((key) => {
        const under = input.property(key);
        return under === null ? [] : keysIn(under);
      });
  // Both methods report `owner` from `select`, which states it as a
  // flag, so what the rule read there is no value for the column.
  const recorded = storageCalls({
    system: "cassette",
    client: declaredBy("tapedeck"),
  }).methods({
    put: {
      kind: "write",
      selector: { of: { at: 0 }, by: keysUnder("where") },
      fields: { of: { at: 0 }, by: keysUnder("data", "select") },
    },
    peek: {
      kind: "read",
      selector: { of: { at: 0 }, by: keysUnder("where") },
      fields: { of: { at: 0 }, by: keysUnder("data", "select") },
    },
  });
  const declared = recorded.slots({
    selector: [["where"]],
    field: [["data"]],
    fieldsOn: ["write"],
  });
  const stating = (method: string): CallOps =>
    callOps({
      method,
      from: ["tapedeck"],
      values: {
        0: {
          where: { side: "a" },
          data: { title: "t" },
          select: { owner: "o" },
        },
      },
    });

  it("gives each column the value under a path it lists, and nothing a rule read elsewhere", () => {
    expect(slotsStated(recorded, stating("put"), run as never)).toEqual([
      "selector side=a",
      "field title=t",
      "field owner=o",
    ]);
    expect(slotsStated(declared, stating("put"), run as never)).toEqual([
      "selector side=a",
      "field title=t",
    ]);
  });

  it("states field slots only on the kinds of access it lists", () => {
    expect(slotsStated(declared, stating("peek"), run as never)).toEqual([
      "selector side=a",
    ]);
  });

  it("states none for a chain that says its calls state none", () => {
    expect(
      slotsStated(recorded.slots("none"), stating("put"), run as never),
    ).toEqual([]);
  });

  it("states nothing for a path the call doesn't write", () => {
    expect(
      slotsStated(
        recorded.slots({ selector: [["filter"]] }),
        stating("put"),
        run as never,
      ),
    ).toEqual([]);
  });

  it("asks nothing of the paths it lists when nobody listens", () => {
    const asked: string[] = [];
    const listed = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    })
      .methods({ put: { kind: "write", fields: ["title"] } })
      .slots({ field: [["data"]] });
    const watched = valueOps({ data: { title: "t" } });
    const ops = callOps({ method: "put", from: ["tapedeck"] });
    const handing: CallOps = {
      ...ops,
      valueAt: () => ({
        ...watched,
        property: (name) => {
          asked.push(name);
          return watched.property(name);
        },
      }),
    };

    expect(run(listed, handing)?.[0]).toMatchObject({
      interaction: { fields: ["title"] },
    });
    expect(asked).toEqual([]);
    expect(slotsStated(listed, handing, run as never)).toEqual([
      "field title=t",
    ]);
    expect(asked).toEqual(["data"]);
  });

  it("finds a value for a column the method lists outright, down a path of several keys", () => {
    const listed = storageCalls({
      system: "cassette",
      client: declaredBy("tapedeck"),
    }).methods({ put: { kind: "write", fields: ["title"] } });
    const ops = callOps({
      method: "put",
      from: ["tapedeck"],
      values: { 0: { data: { row: { title: "t" } } } },
    });

    expect(slotsStated(listed, ops, run as never)).toEqual([]);
    expect(
      slotsStated(
        listed.slots({ field: [["data", "row"]] }),
        ops,
        run as never,
      ),
    ).toEqual(["field title=t"]);
  });

  it("counts as one more link written as data", () => {
    expect(packOf(declared).declarations?.declarations[0]).toMatchObject({
      dataLinks: 3,
      functionLinks: ["selector", "fields"],
    });
  });
});

describe("an operation the call says rather than the name it goes to", () => {
  const helper = storageCalls({ system: "cassette" })
    .methods({
      request: {
        operation: { at: 0 },
        kind: { asks: { at: 0 }, means: { Play: "read", Record: "write" } },
      },
    })
    .input({ at: 1 })
    .container({ at: 1, property: ["Side"] });

  const calling = (operation: string) =>
    run(
      helper,
      callOps({
        callee: "request",
        args: [operation, null],
        values: { 1: { Side: "a" } },
      }),
    );

  it("reports what the argument said and takes the kind from it", () => {
    expect(calling("Record")?.[0]).toMatchObject({
      interaction: { operation: "Record", kind: "write" },
    });
  });

  it("leaves an operation the pack does not list alone", () => {
    expect(calling("Erase")).toBeNull();
  });

  it("gates on nothing, for a helper the project rather than a library wrote", () => {
    expect(packOf(helper).requiresImport).toEqual([]);
  });
});

describe("a pack that reads more files than its chains match in", () => {
  it("takes the further modules the project named for the gate", () => {
    const gated = pack("tapedeck", [store()], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
      requiresImport: ["reel-to-reel"],
    });

    expect(gated.requiresImport).toEqual(["tapedeck", "reel-to-reel"]);
  });

  // Only the TypeScript adapter reads these. No Python or Ruby library
  // decorates a parameter, and neither adapter gates on generated modules.
  it("hands the adapters the decorators, generated modules and inputs it states", () => {
    const generatedModules = {
      of: "tapedeck",
      markers: ["tapedeck.schema"],
      dirs: (fromDir: string) => [`${fromDir}/generated`],
    };
    const inputs = () => ["/repo/tapedeck.yaml"];
    const body = classBody({
      calls: {
        tracks: association({ name: { at: 0 }, plural: true }),
        rewinds: callback({ methods: { from: 0 }, events: ["play"] }),
      },
    });
    const stated = pack("tapedeck", [store()], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
      parameterSuppliers: [{ module: "tapedeck", name: "InjectDeck" }],
      classBodies: [body],
      generatedModules,
      discoveryInputs: inputs,
    });

    expect(stated).toMatchObject({
      parameterSuppliers: [{ module: "tapedeck", name: "InjectDeck" }],
      classBodies: [body],
      generatedModules,
      discoveryInputs: inputs,
    });
    // The pack health report counts each call the body declares as data.
    expect(stated.declarations?.declarations.at(-1)).toMatchObject({
      name: "classBody",
      dataLinks: 2,
      functionLinks: [],
    });
    const bare = packOf(store());
    for (const field of [
      "parameterSuppliers",
      "classBodies",
      "generatedModules",
      "discoveryInputs",
    ]) {
      expect(bare).not.toHaveProperty(field);
    }
  });

  it("gates on every module an origin built from others mentions", () => {
    const either = storageCalls({
      system: "cassette",
      client: anyOf(
        declaredBy("tapedeck"),
        returnedBy("deck", constructedFrom("player")),
      ),
    })
      .methods({ get: READ_KEY })
      .example('deck.get("side_a:1")');

    expect(packOf(either).requiresImport).toEqual(["tapedeck", "player"]);
  });

  it("gates on the modules allOf mentions, and none for a read off a runtime object", () => {
    const both = storageCalls({
      system: "cassette",
      client: allOf(readOff(handedIn("env")), declaredBy("tapedeck")),
    })
      .methods({ get: READ_KEY })
      .example('env.DECK.get("side_a:1")');

    expect(packOf(both).requiresImport).toEqual(["tapedeck"]);
    expect(modulesOf(readOff(handedIn("env")))).toEqual([]);
  });
});

const STATEMENT: SqlMethod = { statement: { at: 0 } };

const queries = (over: { dialect?: string } = {}) =>
  sqlStatements({
    system: "postgresql",
    dialect: over.dialect ?? "postgresql",
    client: declaredBy("tapedeck"),
  })
    .methods({ query: STATEMENT, exec: STATEMENT })
    .example('deck.query("SELECT id FROM tapes")');

function runQuery(
  calls: ReturnType<typeof queries>,
  ops: CallOps,
): Effect[] | null {
  const [recognizer] =
    pack("tapedeck", [calls], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
    }).accessRecognizers ?? [];
  if (recognizer === undefined) {
    throw new Error("the pack compiled no recognizer");
  }
  return recognizer(null, { ops });
}

const asking = (statement: unknown, method = "query") =>
  runQuery(
    queries(),
    callOps({
      method,
      from: ["tapedeck"],
      callee: "deck.query",
      values: { 0: statement },
    }),
  );

/** A table object a query interpolates, with the name its factory gave. */
const tableHole = (from: string, table: string) =>
  callOps({ method: null, from: [from], args: [table] });

/** The same chain, told that a hole is a table its factory call settles. */
const interpolating = (parts: string[], holes: (CallOps | null)[]) =>
  runQuery(
    queries().interpolating({
      from: constructedFrom("tapedeck"),
      named: { at: 0 },
    }),
    callOps({
      method: "query",
      from: ["tapedeck"],
      callee: "deck.query",
      values: { 0: { parts, holes } },
    }),
  );

describe("a chain over statements written as SQL", () => {
  it("writes the operation before the selector, as every other storage access does", () => {
    const [effect] = asking("SELECT id FROM users WHERE id = 1") ?? [];

    expect(
      effect?.type === "interaction" ? Object.keys(effect.interaction) : [],
    ).toEqual(["class", "kind", "fields", "operation", "selector"]);
  });

  it("emits one access per table the statement touches", () => {
    const effects = asking(
      "SELECT u.email, o.total FROM users u JOIN orders o ON o.user_id = u.id WHERE u.id = 1",
    );

    expect(effects).toEqual([
      {
        type: "interaction",
        binding: {
          transport: "postgresql",
          semantics: {
            name: "storage",
            storageSystem: "postgresql",
            scope: "default",
            container: "users",
            accessPath: null,
          },
          recognition: "@suss/framework-tapedeck",
        },
        callee: "deck.query",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["email", "id"],
          operation: "query",
          selector: ["id"],
        },
      },
      {
        type: "interaction",
        binding: {
          transport: "postgresql",
          semantics: {
            name: "storage",
            storageSystem: "postgresql",
            scope: "default",
            container: "orders",
            accessPath: null,
          },
          recognition: "@suss/framework-tapedeck",
        },
        callee: "deck.query",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["total", "user_id"],
          operation: "query",
        },
      },
    ]);
  });

  it("takes the kind from the statement rather than from the method", () => {
    expect(asking("UPDATE tapes SET side = 'b' WHERE id = 1", "exec")).toEqual([
      expect.objectContaining({
        interaction: expect.objectContaining({
          kind: "write",
          fields: ["side"],
          selector: ["id"],
        }),
      }),
    ]);
  });

  it("reads a statement the source wrote with holes in it", () => {
    const effects = asking(["SELECT id FROM tapes WHERE side = ", ""]);

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "tapes" } },
      interaction: { kind: "read", selector: ["side"] },
    });
  });

  it("says nothing for a statement nobody can read", () => {
    expect(asking("MOUNT tapes")).toBeNull();
  });

  it("puts the name a hole gives into the statement before the parse", () => {
    const effects = interpolating(
      ["SELECT id FROM ", " WHERE side = ", ""],
      [tableHole("tapedeck", "tapes"), null],
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "tapes" } },
      interaction: { kind: "read", fields: ["id"], selector: ["side"] },
    });
  });

  it("keeps the read when the hole's table comes from somewhere else, with no name for it", () => {
    const effects = interpolating(
      ["SELECT id FROM ", ""],
      [tableHole("other", "tapes")],
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: null } },
      interaction: { kind: "read", fields: ["id"] },
    });
  });

  it("reads every hole where the pack says nowhere in particular", () => {
    const effects = runQuery(
      queries().interpolating({ named: { at: 0 } }),
      callOps({
        method: "query",
        from: ["tapedeck"],
        callee: "deck.query",
        values: {
          0: {
            parts: ["SELECT id FROM ", ""],
            holes: [tableHole("other", "tapes")],
          },
        },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "tapes" } },
    });
  });

  it("gates on the modules a hole has to have come from", () => {
    const assembled = pack(
      "tapedeck",
      [
        queries().interpolating({
          from: constructedFrom("tapedeck-schema"),
          named: { at: 0 },
        }),
      ],
      { languages: ["typescript"], recognizedAs: "@suss/framework-tapedeck" },
    );

    expect(assembled.requiresImport).toEqual(["tapedeck", "tapedeck-schema"]);
  });

  it("says nothing where the call states no statement at all", () => {
    expect(
      runQuery(queries(), callOps({ method: "query", from: ["tapedeck"] })),
    ).toBeNull();
  });

  it("leaves the same method on somebody else's client alone", () => {
    expect(
      runQuery(
        queries(),
        callOps({
          method: "query",
          from: ["other"],
          values: { 0: "SELECT id FROM tapes" },
        }),
      ),
    ).toBeNull();
  });

  it("parses in the dialect the pack states, not the store's own name", () => {
    const effects = runQuery(
      queries({ dialect: "sqlite" }),
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: { 0: "SELECT id FROM tapes" },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { storageSystem: "postgresql" } },
    });
  });

  it("binds a call, and reads its statement, in the store its file's project uses", () => {
    const asked: string[] = [];
    const byProject: ProjectSystem = {
      byFile: (file) => {
        asked.push(file);
        return file.startsWith("/legacy/") ? "mysql" : null;
      },
      otherwise: "postgresql",
    };
    const perProject = sqlStatements({
      system: byProject,
      dialect: byProject,
      client: declaredBy("tapedeck"),
    }).methods({ query: STATEMENT });
    const systemsIn = (file: string, statement: string) =>
      (
        runQuery(
          perProject,
          callOps({
            method: "query",
            from: ["tapedeck"],
            values: { 0: statement },
            file,
          }),
        ) ?? []
      ).map((effect) =>
        effect.type === "interaction" &&
        effect.binding.semantics.name === "storage"
          ? effect.binding.semantics.storageSystem
          : null,
      );

    expect(systemsIn("/legacy/tapes.ts", "SELECT id FROM tapes")).toEqual([
      "mysql",
    ]);
    expect(systemsIn("/app/tapes.ts", "SELECT id FROM tapes")).toEqual([
      "postgresql",
    ]);
    // One question for the store and one for the dialect, per call.
    expect(asked).toEqual([
      "/legacy/tapes.ts",
      "/legacy/tapes.ts",
      "/app/tapes.ts",
      "/app/tapes.ts",
    ]);
  });

  it("records the wire a pack states, where it differs from the store", () => {
    const overWire = sqlStatements({
      system: "d1",
      transport: "cloudflare-api",
      dialect: "sqlite",
      client: declaredBy("tapedeck"),
    }).methods({ query: STATEMENT });
    const effects = runQuery(
      overWire,
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: { 0: "SELECT id FROM tapes" },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { transport: "cloudflare-api" },
    });
  });

  it("matches on the method alone, for a helper a project wrote itself", () => {
    const helper = sqlStatements({
      system: "postgresql",
      dialect: "postgresql",
    }).methods({ runQuery: STATEMENT });
    const effects = runQuery(
      helper,
      callOps({
        method: "runQuery",
        from: [],
        values: { 0: "SELECT id FROM tapes" },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "tapes" } },
    });
  });

  it("tries each pick a method states until one reaches a statement", () => {
    const eitherWay = sqlStatements({
      system: "postgresql",
      dialect: "postgresql",
      client: declaredBy("tapedeck"),
    }).methods({
      query: { statement: [{ at: 0 }, { at: 0, property: ["text"] }] },
    });
    const config = runQuery(
      eitherWay,
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: { 0: { text: "SELECT id FROM tapes WHERE side = $1" } },
      }),
    );
    const plain = runQuery(
      eitherWay,
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: { 0: "SELECT id FROM tapes WHERE side = $1" },
      }),
    );

    expect(containerOf(config?.[0])).toBe("tapes");
    expect(containerOf(plain?.[0])).toBe("tapes");
  });

  it("writes what the source settled a hole to into a quoted name", () => {
    const effects = runQuery(
      queries({ dialect: "bigquery" }),
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: {
          0: {
            parts: ["SELECT id FROM `", "`"],
            holes: [],
            settled: ["analytics-prod.core.dim_account"],
          },
        },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: {
        semantics: { container: "dim_account", scope: "core" },
      },
    });
  });

  it("falls back to the pack's scope where the statement qualifies nothing", () => {
    const effects = runQuery(
      queries({ dialect: "bigquery" }),
      callOps({
        method: "query",
        from: ["tapedeck"],
        values: { 0: "SELECT id FROM dim_account" },
      }),
    );

    expect(effects?.[0]).toMatchObject({
      binding: { semantics: { container: "dim_account", scope: "default" } },
    });
  });

  it("takes the namespace the call says for a table the statement leaves bare", () => {
    const inArea = queries({ dialect: "bigquery" }).scope({
      of: [{ to: "receiver", method: "area" }],
      at: 0,
    });
    const asked = (area: string | null) =>
      runQuery(
        inArea,
        callOps({
          method: "query",
          from: ["tapedeck"],
          values: {
            0: "SELECT t.id FROM tapes t JOIN `archive.reels` r ON r.tape_id = t.id",
          },
          receiver: callOps({ method: "area", args: [area] }),
        }),
      );

    expect(
      asked("core")?.map((effect) =>
        effect.type === "interaction" ? effect.binding?.semantics : null,
      ),
    ).toEqual([
      expect.objectContaining({ container: "tapes", scope: "core" }),
      expect.objectContaining({ container: "reels", scope: "archive" }),
    ]);
    expect(asked(null)?.[0]).toMatchObject({
      binding: { semantics: { container: "tapes", scope: "default" } },
    });
  });

  it("goes on the access walk, since a template is not an invocation", () => {
    const assembled = pack("tapedeck", [queries()], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
    });

    expect(assembled.invocationRecognizers).toEqual([]);
    expect(assembled.accessRecognizers).toHaveLength(1);
    expect(assembled.declarations?.declarations).toEqual([
      {
        name: "postgresql",
        dataLinks: 2,
        functionLinks: [],
        astLinks: [],
        example: 'deck.query("SELECT id FROM tapes")',
      },
    ]);
  });
});

describe("a chain over statements against a database its contract declares", () => {
  const ledger = (walk?: "invocation" | "access") =>
    sqlStatements({
      system: "d1",
      dialect: "sqlite",
      client: declaredBy("tapedeck"),
      ...(walk === undefined ? {} : { walk }),
    })
      .methods({ prepare: STATEMENT })
      .container({ of: [{ to: "member" }] })
      .example('env.LEDGER.prepare("SELECT total FROM entries")');

  const assembled = (walk?: "invocation" | "access") =>
    pack("tapedeck", [ledger(walk)], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
    });

  /** What the chain records for one `env.LEDGER.prepare(statement)`. */
  const prepared = (statement: unknown): Effect[] | null => {
    const [recognizer] = assembled("invocation").invocationRecognizers ?? [];
    return (
      recognizer?.(null, {
        ops: callOps({
          method: "prepare",
          from: ["tapedeck"],
          callee: "env.LEDGER.prepare",
          member: callOps({ method: "LEDGER" }),
          values: { 0: statement },
        }),
      }) ?? null
    );
  };

  it("records one access per call on the member, a write when the statement writes any table", () => {
    expect(
      prepared("INSERT INTO entries (day) SELECT day FROM drafts"),
    ).toEqual([
      {
        type: "interaction",
        binding: {
          transport: "d1",
          semantics: {
            name: "storage",
            storageSystem: "d1",
            scope: "default",
            container: "LEDGER",
            accessPath: null,
          },
          recognition: "@suss/framework-tapedeck",
        },
        callee: "env.LEDGER.prepare",
        interaction: {
          class: "storage-access",
          kind: "write",
          fields: [],
          operation: "prepare",
        },
      },
    ]);
  });

  it("reads a statement that only reads as one read, and records nothing for text it cannot parse", () => {
    const read = prepared(
      "SELECT e.total FROM entries e JOIN days d ON d.id = e.day",
    );

    expect(read).toHaveLength(1);
    expect(read?.[0]).toMatchObject({ interaction: { kind: "read" } });
    expect(prepared("NOT A STATEMENT ;;;")).toBeNull();
  });

  it("goes on the walk the chain states, and the access walk otherwise", () => {
    const walks = (walk?: "invocation" | "access") => {
      const built = assembled(walk);
      return {
        invocation: built.invocationRecognizers?.length ?? 0,
        access: built.accessRecognizers?.length ?? 0,
      };
    };

    expect(walks("invocation")).toEqual({ invocation: 1, access: 0 });
    expect(walks()).toEqual({ invocation: 0, access: 1 });
  });
});

describe("the value a statement's placeholders take", () => {
  const withValues = sqlStatements({
    system: "postgresql",
    dialect: "postgresql",
    client: declaredBy("tapedeck"),
  }).methods({
    query: {
      statement: [{ at: 0 }, { at: 0, property: ["text"] }],
      parameters: [{ at: 1 }, { at: 0, property: ["values"] }],
    },
  });

  const stated = (values: Record<number, unknown>) =>
    slotsStated(
      withValues,
      callOps({ method: "query", from: ["tapedeck"], values }),
      runQuery as never,
    );

  it("takes each numbered placeholder's value from where the method says", () => {
    expect(
      stated({
        0: "UPDATE tapes SET title = $2 WHERE id = $1",
        1: ["t-1", "Side A"],
      }),
    ).toEqual(["field title=Side A", "selector id=t-1"]);
  });

  it("takes a named placeholder's value from the entry of that name", () => {
    expect(
      stated({
        0: "SELECT id FROM tapes WHERE owner = :owner",
        1: { owner: "ann" },
      }),
    ).toEqual(["selector owner=ann"]);
  });

  it("reads the values out of a config object the same way", () => {
    expect(
      stated({
        0: { text: "SELECT id FROM tapes WHERE owner = $1", values: ["ann"] },
      }),
    ).toEqual(["selector owner=ann"]);
  });

  it("takes a template's placeholders from what fills its holes", () => {
    expect(
      stated({
        0: {
          parts: ["SELECT id FROM tapes WHERE owner = ", ""],
          holes: [null],
          settled: ["ann"],
        },
      }),
    ).toEqual(["selector owner=ann"]);
  });

  it("reads a template that writes its own placeholders the way plain text is read", () => {
    expect(
      stated({
        0: {
          parts: ["SELECT id FROM ", " WHERE owner = $1"],
          holes: [null],
          settled: ["tapes"],
        },
        1: ["ann"],
      }),
    ).toEqual(["selector owner=ann"]);
  });

  it("says nothing for a placeholder the call passes no value for", () => {
    expect(stated({ 0: "SELECT id FROM tapes WHERE owner = $1" })).toEqual([]);
  });
});

describe("reading the ops off a context", () => {
  it("gives null for a context with none", () => {
    expect(opsIn(undefined)).toBeNull();
    expect(opsIn({})).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A chain that sends a message
// ---------------------------------------------------------------------------

/** Where every one of these declarations says the message is. */
const IN_THE_COMMAND = {
  send: { input: { at: 0 } },
} as const;

const sends = (over: Partial<Parameters<typeof messageSends>[0]> = {}) =>
  messageSends({
    wire: "aws_sqs",
    client: declaredBy("tapedeck"),
    messages: { each: "theInput" },
    channel: [{ property: ["QueueUrl"] }],
    body: "MessageBody",
    ...over,
  })
    .methods(IN_THE_COMMAND)
    .example('client.send({ QueueUrl: "orders" })');

function runSend(
  calls: ReturnType<typeof sends>,
  ops: CallOps,
): Effect[] | null {
  const [recognizer] =
    pack("tapedeck", [calls], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
    }).invocationRecognizers ?? [];
  if (recognizer === undefined) {
    throw new Error("the pack compiled no recognizer");
  }
  return recognizer(null, { ops });
}

const channelsOf = (effects: Effect[] | null) =>
  (effects ?? []).map((effect) =>
    effect.type === "interaction" &&
    effect.binding?.semantics.name === "message-bus"
      ? effect.binding.semantics.channel
      : null,
  );

describe("a chain that sends one message", () => {
  it("reads the channel and the body off the call's input", () => {
    const effects = runSend(
      sends(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { QueueUrl: "orders", MessageBody: "{}" } },
      }),
    );
    expect(channelsOf(effects)).toEqual(["orders"]);
    expect(
      effects?.[0]?.type === "interaction" ? effects[0].interaction : null,
    ).toEqual({
      class: "message-send", // The body rides as the form an effect records an argument, so
      // the field set a consumer reads pairs against it. Text cannot
      // be paired field by field.
      body: { kind: "string", value: "{}" },
    });
  });

  it("says nothing when the call states no input at all", () => {
    expect(
      runSend(sends(), callOps({ method: "send", from: ["tapedeck"] })),
    ).toBeNull();
  });

  it("takes the library's default for a part the message leaves out", () => {
    const effects = runSend(
      sends({
        channel: [
          { property: ["Bus"], whenAbsent: "default" },
          { property: ["Kind"] },
        ],
      }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { Kind: "OrderPlaced" } },
      }),
    );
    expect(channelsOf(effects)).toEqual(["default#OrderPlaced"]);
  });

  it("leaves the channel unnamed when a part is written but unsettled", () => {
    // Absent and unsettled are not the same thing. Absent means the
    // library fills the part in. Written-but-unsettled means the code
    // did say, somewhere this run cannot read, and claiming the
    // default there would place the send on a channel it never goes to.
    const effects = runSend(
      sends({
        channel: [{ property: ["QueueUrl"], whenAbsent: "default" }],
        unsettledName: "nothing",
      }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { QueueUrl: true } },
      }),
    );
    expect(channelsOf(effects)).toEqual([null]);
  });

  it("lets one part keep the reference while another gives nothing", () => {
    const effects = runSend(
      sends({
        channel: [
          { property: ["Bus"], unsettled: "reference" },
          { property: ["Kind"], unsettled: "nothing" },
        ],
        unsettledName: "nothing",
      }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { Bus: "orders", Kind: "OrderPlaced" } },
      }),
    );
    expect(channelsOf(effects)).toEqual(["orders#OrderPlaced"]);
  });

  it("rides the routing key along without joining the channel", () => {
    const effects = runSend(
      sends({ routingKey: "Source" }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: {
          0: {
            QueueUrl: "orders",
            Source: "orders.service",
            MessageBody: "{}",
          },
        },
      }),
    );
    expect(channelsOf(effects)).toEqual(["orders"]);
    const sent =
      effects?.[0]?.type === "interaction" &&
      effects[0].interaction.class === "message-send"
        ? effects[0].interaction
        : null;
    expect(sent?.routingKey).toBe("orders.service");
  });

  it("reads a part written once beside the list of messages", () => {
    // A batch command states the queue on the call's input and the
    // messages one entry at a time, so the part says where it is.
    const effects = runSend(
      sends({
        messages: { each: "in", property: "Entries" },
        channel: [{ property: ["QueueUrl"], on: "theInput" }],
      }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: {
          0: {
            QueueUrl: "orders",
            Entries: [{ MessageBody: "{}" }, { MessageBody: "{}" }],
          },
        },
      }),
    );
    expect(channelsOf(effects)).toEqual(["orders", "orders"]);
  });

  it("leaves the routing key off when the message does not state one", () => {
    const effects = runSend(
      sends({ routingKey: "Source" }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { QueueUrl: "orders", MessageBody: "{}" } },
      }),
    );
    const sent =
      effects?.[0]?.type === "interaction" &&
      effects[0].interaction.class === "message-send"
        ? effects[0].interaction
        : null;
    expect(sent).not.toBeNull();
    expect(sent?.routingKey).toBeUndefined();
  });
});

describe("a chain that sends many", () => {
  const batch = () => sends({ messages: { each: "in", property: "Entries" } });

  it("records one message per entry", () => {
    expect(
      channelsOf(
        runSend(
          batch(),
          callOps({
            method: "send",
            from: ["tapedeck"],
            values: {
              0: {
                Entries: [{ QueueUrl: "orders" }, { QueueUrl: "invoices" }],
              },
            },
          }),
        ),
      ),
    ).toEqual(["orders", "invoices"]);
  });

  it("records one send with nothing claimed when the list is unreadable", () => {
    // A batch whose list this run cannot read is still a send. It used
    // to be dropped whole, and a service that sends read as one that
    // sends nothing.
    const effects = runSend(
      batch(),
      callOps({ method: "send", from: ["tapedeck"], values: { 0: {} } }),
    );
    expect(channelsOf(effects)).toEqual([null]);
  });
});

describe("a channel the client was built with", () => {
  // `queue.add(name, data)` on `new Queue("emails")`.
  const adds = (
    over: Partial<Parameters<typeof messageSends>[0]> = {},
    table: Record<string, MessageSendMethod> = { add: { input: { at: 1 } } },
  ) =>
    messageSends({
      wire: "bullmq",
      client: declaredBy("tapedeck"),
      messages: { each: "theInput" },
      channel: [{ argument: { of: [{ to: "receiver" }], at: 0 } }],
      body: { whole: "message" },
      routingKey: { at: 0 },
      unsettledName: "nothing",
      ...over,
    })
      .methods(table)
      .example('queue.add("welcome", { userId })');

  // A name the source wrote as something other than a string settles to nothing.
  const queueBuiltWith = (name: string | boolean) =>
    callOps({ callee: "Queue", values: { 0: name } });

  const sentOn = (effects: Effect[] | null) =>
    effects?.[0]?.type === "interaction" &&
    effects[0].interaction.class === "message-send"
      ? effects[0].interaction
      : null;

  it("reads the channel off the construction the receiver was made by", () => {
    const effects = runSend(
      adds(),
      callOps({
        method: "add",
        from: ["tapedeck"],
        callee: "queue.add",
        receiver: queueBuiltWith("emails"),
        values: { 0: "welcome", 1: "{}" },
      }),
    );
    expect(channelsOf(effects)).toEqual(["emails"]);
    expect(sentOn(effects)).toEqual({
      class: "message-send",
      body: { kind: "string", value: "{}" },
      routingKey: "welcome",
    });
  });

  it("names no channel when the construction's argument does not settle", () => {
    const effects = runSend(
      adds(),
      callOps({
        method: "add",
        from: ["tapedeck"],
        receiver: queueBuiltWith(true),
        values: { 1: "{}" },
      }),
    );
    expect(channelsOf(effects)).toEqual([null]);
    expect(sentOn(effects)?.routingKey).toBeUndefined();
  });

  it("names no channel when the receiver is no call this run can see", () => {
    const effects = runSend(
      adds(),
      callOps({ method: "add", from: ["tapedeck"], values: { 1: "{}" } }),
    );
    expect(channelsOf(effects)).toEqual([null]);
  });

  it("records one message per item when the input is the list", () => {
    const effects = runSend(
      adds(
        { messages: { each: "inTheInput" }, body: "data", routingKey: "name" },
        { addBulk: { input: { at: 0 } } },
      ),
      callOps({
        method: "addBulk",
        from: ["tapedeck"],
        receiver: queueBuiltWith("emails"),
        values: {
          0: [
            { name: "welcome", data: "{}" },
            { name: "digest", data: "[]" },
          ],
        },
      }),
    );
    expect(channelsOf(effects)).toEqual(["emails", "emails"]);
    expect(
      (effects ?? []).map((effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "message-send"
          ? effect.interaction.routingKey
          : null,
      ),
    ).toEqual(["welcome", "digest"]);
  });
});

describe("a channel written in more than one place", () => {
  const twoParts = () =>
    sends({
      wire: "eventbridge",
      messages: { each: "in", property: "Entries" },
      channel: [
        { property: ["EventBusName"], whenAbsent: "default" },
        { property: ["DetailType"] },
      ],
      unsettledName: "nothing",
    });

  const entries = (entry: Record<string, unknown>) =>
    callOps({
      method: "send",
      from: ["tapedeck"],
      values: { 0: { Entries: [entry] } },
    });

  it("joins the parts in the order they are written", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({ EventBusName: "orders", DetailType: "Placed" }),
        ),
      ),
    ).toEqual(["orders#Placed"]);
  });

  it("uses what the library uses when a part is left out", () => {
    expect(
      channelsOf(runSend(twoParts(), entries({ DetailType: "Placed" }))),
    ).toEqual(["default#Placed"]);
  });

  it("names no channel when a part is written where nothing can read it", () => {
    // A send named by half of itself would pair across buses.
    expect(
      channelsOf(runSend(twoParts(), entries({ EventBusName: "orders" }))),
    ).toEqual([null]);
  });

  it("joins with whatever separator the pack asks for", () => {
    expect(
      channelsOf(
        runSend(
          sends({
            messages: { each: "in", property: "Entries" },
            channel: [
              { property: ["EventBusName"] },
              { property: ["DetailType"] },
            ],
            channelSeparator: "/",
          }),
          entries({ EventBusName: "orders", DetailType: "Placed" }),
        ),
      ),
    ).toEqual(["orders/Placed"]);
  });
});

describe("a channel part that is one of a few strings", () => {
  const twoParts = () =>
    sends({
      wire: "eventbridge",
      messages: { each: "in", property: "Entries" },
      channel: [
        { property: ["EventBusName"], whenAbsent: "default" },
        { property: ["DetailType"] },
      ],
      unsettledName: "nothing",
    });

  const entries = (entry: Record<string, unknown>) =>
    callOps({
      method: "send",
      from: ["tapedeck"],
      values: { 0: { Entries: [entry] } },
    });

  const numbered = (count: number, prefix: string): OneOf => ({
    oneOf: Array.from({ length: count }, (_, i) => `${prefix}${i}`),
    spelled: `${prefix}{n}`,
  });

  it("sends once per string", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({
            EventBusName: "orders",
            DetailType: {
              oneOf: ["record.delete", "record.insert"],
              spelled: "record.{op}",
            },
          }),
        ),
      ),
    ).toEqual(["orders#record.delete", "orders#record.insert"]);
  });

  it("sends once per pair when two parts are each one of a few", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({
            EventBusName: { oneOf: ["blue", "green"], spelled: "{bus}" },
            DetailType: { oneOf: ["placed", "shipped"], spelled: "{kind}" },
          }),
        ),
      ),
    ).toEqual(["blue#placed", "blue#shipped", "green#placed", "green#shipped"]);
  });

  it("reads one name for a part with more strings than the cap", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({ EventBusName: "orders", DetailType: numbered(17, "m") }),
        ),
      ),
    ).toEqual(["orders#m{n}"]);
  });

  it("reads one name for each part when the pairs run past the cap", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({
            EventBusName: numbered(5, "bus"),
            DetailType: numbered(5, "kind"),
          }),
        ),
      ),
    ).toEqual(["bus{n}#kind{n}"]);
  });

  it("reads one name for a value that is only ever one string", () => {
    expect(
      channelsOf(
        runSend(
          twoParts(),
          entries({
            EventBusName: "orders",
            DetailType: { oneOf: ["placed"], spelled: "placed" },
          }),
        ),
      ),
    ).toEqual(["orders#placed"]);
  });
});

describe("what a declaration leaves out", () => {
  it("records no body when the pack does not say where one is", () => {
    const effects = runSend(
      messageSends({
        wire: "aws_sqs",
        client: declaredBy("tapedeck"),
        messages: { each: "theInput" },
        channel: [{ property: ["QueueUrl"] }],
      })
        .methods(IN_THE_COMMAND)
        .example('client.send({ QueueUrl: "orders" })'),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { QueueUrl: "orders", MessageBody: "{}" } },
      }),
    );
    expect(
      effects?.[0]?.type === "interaction" ? effects[0].interaction : null,
    ).toEqual({ class: "message-send" });
  });
});

describe("naming which export a client was made from", () => {
  it("takes the modules and the export names together", () => {
    expect(
      constructedFrom({
        from: ["@aws-sdk/client-sqs"],
        named: ["SendMessageBatchCommand"],
      }),
    ).toEqual({
      origin: "constructed",
      importedFrom: ["@aws-sdk/client-sqs"],
      named: ["SendMessageBatchCommand"],
    });
  });

  it("takes the modules alone, and matches whatever they export", () => {
    expect(constructedFrom("@aws-sdk/client-sqs")).toEqual({
      origin: "constructed",
      importedFrom: ["@aws-sdk/client-sqs"],
    });
  });
});

describe("a bare call of the tracked client", () => {
  const hookStore = () =>
    storageCalls({ system: "cassette", client: constructedFrom("tapedeck") })
      .methods({ get: READ_KEY })
      .calls({ kind: "read", fields: { selectorParam: 0 } })
      .example("useDeck((s) => s.sideA)");

  const written = callOps({ from: ["tapedeck"], callee: "makeDeck()" });

  it("matches by what the callee was written as, reading the selector", () => {
    const effects = run(
      hookStore(),
      callOps({
        callee: "useDeck",
        namedCallee: true,
        writtenAs: written,
        selectorReads: { 0: ["sideA"] },
      }),
    );

    expect(effects).toHaveLength(1);
    expect(effects?.[0]).toMatchObject({
      callee: "useDeck",
      interaction: {
        class: "storage-access",
        kind: "read",
        fields: ["sideA"],
        operation: "useDeck",
      },
    });
  });

  it("leaves a bare call written from another module alone", () => {
    const effects = run(
      hookStore(),
      callOps({
        callee: "useOther",
        namedCallee: true,
        writtenAs: callOps({ from: ["elsewhere"] }),
      }),
    );
    expect(effects).toBeNull();
  });

  it("leaves an expression called in place alone", () => {
    const effects = run(
      hookStore(),
      callOps({
        callee: "makeDeck()",
        namedCallee: false,
        writtenAs: written,
      }),
    );
    expect(effects).toBeNull();
  });

  it("names the call after the export its callee was imported as", () => {
    const effects = run(
      hookStore(),
      callOps({
        callee: "useTape",
        namedCallee: true,
        writtenAs: written,
        importedAs: "useDeck",
      }),
    );

    expect(effects?.[0]).toMatchObject({
      callee: "useTape",
      interaction: { operation: "useDeck" },
    });
  });

  it("still matches the methods table on the same chain", () => {
    const effects = run(
      hookStore(),
      callOps({ method: "get", from: ["tapedeck"], args: ["side_a:1"] }),
    );
    expect(effects).toHaveLength(1);
  });
});

describe("a call with no receiver, imported under another name", () => {
  it("is read as the export, which the methods table lists", () => {
    const effects = run(
      store(),
      callOps({
        callee: "fetchOne",
        importedAs: "get",
        from: ["tapedeck"],
        args: ["side_a:1"],
      }),
    );

    expect(effects?.[0]).toMatchObject({
      callee: "fetchOne",
      interaction: { kind: "read", operation: "get", selector: ["side_a:1"] },
    });
  });

  it("matches nothing when the export is not listed either, or the call is not from the client", () => {
    expect(
      run(
        store(),
        callOps({ callee: "fetchOne", importedAs: "drop", from: ["tapedeck"] }),
      ),
    ).toBeNull();
    expect(
      run(store(), callOps({ callee: "fetchOne", importedAs: "get" })),
    ).toBeNull();
    expect(
      run(store(), callOps({ callee: "fetchOne", from: ["tapedeck"] })),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A chain that invokes a deployed unit
// ---------------------------------------------------------------------------

const invokes = (over: Partial<Parameters<typeof unitInvokes>[0]> = {}) =>
  unitInvokes({
    platform: "lambda",
    client: declaredBy("tapedeck"),
    named: ["FunctionName"],
    payload: "Payload",
    ...over,
  })
    .methods(IN_THE_COMMAND)
    .example('client.send({ FunctionName: "worker" })');

/** The same declaration with no payload property, which is its own shape. */
const invokesWithNoPayload = () =>
  unitInvokes({
    platform: "lambda",
    client: declaredBy("tapedeck"),
    named: ["FunctionName"],
  })
    .methods(IN_THE_COMMAND)
    .example('client.send({ FunctionName: "worker" })');

function runInvoke(
  calls: ReturnType<typeof invokes>,
  ops: CallOps,
): Effect[] | null {
  const [recognizer] =
    pack("tapedeck", [calls], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-tapedeck",
    }).invocationRecognizers ?? [];
  if (recognizer === undefined) {
    throw new Error("the pack compiled no recognizer");
  }
  return recognizer(null, { ops });
}

const unitsOf = (effects: Effect[] | null) =>
  (effects ?? []).map((effect) =>
    effect.type === "interaction" &&
    effect.binding?.semantics.name === "unit-invocation"
      ? effect.binding.semantics.instanceName
      : null,
  );

describe("a send whose arguments are the message", () => {
  const OVER_THE_CALL = {
    wire: "aws_sqs",
    messages: { each: "theCall" },
    channel: [{ argument: { at: 0 } }],
    body: { argument: { at: 1 } },
    unsettledName: "nothing",
  } as const;

  const dispatches = () =>
    messageSends({
      ...OVER_THE_CALL,
      client: typed({ from: ["relay"], named: ["Dispatcher"] }),
    })
      .methods({ dispatch: {} })
      .example('to.dispatch("orders", "{}")');

  it("reads the channel and the body off the call's own arguments", () => {
    const effects = runSend(
      dispatches(),
      callOps({
        method: "dispatch",
        from: ["relay"],
        callee: "to.dispatch",
        values: { 0: "orders", 1: "{}" },
      }),
    );

    expect(channelsOf(effects)).toEqual(["orders"]);
    expect(effects?.[0]).toMatchObject({
      callee: "to.dispatch",
      interaction: {
        class: "message-send",
        body: { kind: "string", value: "{}" },
      },
    });
  });

  it("records the send with no channel and no body when the call passes neither", () => {
    const effects = runSend(
      dispatches(),
      callOps({ method: "dispatch", from: ["relay"] }),
    );

    expect(channelsOf(effects)).toEqual([null]);
    expect(
      effects?.[0]?.type === "interaction" ? effects[0].interaction : null,
    ).toEqual({ class: "message-send" });
  });

  it("matches nothing for a method that states no input anywhere else", () => {
    const noInput = messageSends({
      wire: "aws_sqs",
      client: declaredBy("tapedeck"),
      messages: { each: "theInput" },
      channel: [{ property: ["QueueUrl"] }],
    }).methods({ send: {} });

    expect(
      runSend(
        noInput,
        callOps({
          method: "send",
          from: ["tapedeck"],
          values: { 0: { QueueUrl: "orders" } },
        }),
      ),
    ).toBeNull();
  });

  it("matches a bare call of a function the file imported, by the callee itself", () => {
    const publishes = messageSends({
      ...OVER_THE_CALL,
      client: imported({ from: ["ledger"], named: ["publish"] }),
    })
      .calls({})
      .example('publish("ledger", "{}")');
    const bare = (from: string[]) =>
      callOps({
        callee: "publish",
        namedCallee: true,
        from,
        values: { 0: "ledger" },
      });

    expect(channelsOf(runSend(publishes, bare(["ledger"])))).toEqual([
      "ledger",
    ]);
    expect(runSend(publishes, bare(["elsewhere"]))).toBeNull();
  });

  it.each([
    ["declared by", declaredBy("tapedeck")],
    ["returned by", returnedBy("make", constructedFrom("tapedeck"))],
    ["typed as", typed({ from: ["tapedeck"], named: ["Deck"] })],
    ["any of", anyOf(imported({ from: ["ledger"] }), declaredBy("tapedeck"))],
  ])(
    "matches a bare call by the call its callee was written as, for a client %s a module",
    (_, client) => {
      const writtenCalls = messageSends({ ...OVER_THE_CALL, client }).calls({});
      const effects = runSend(
        writtenCalls,
        callOps({
          callee: "send",
          namedCallee: true,
          writtenAs: callOps({ from: ["tapedeck"] }),
          values: { 0: "orders" },
        }),
      );

      expect(channelsOf(effects)).toEqual(["orders"]);
    },
  );
});

describe("a chain that invokes one unit", () => {
  it("reads the unit and the payload off the call's input", () => {
    const effects = runInvoke(
      invokes(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { FunctionName: "worker", Payload: "{}" } },
      }),
    );
    expect(unitsOf(effects)).toEqual(["worker"]);
    expect(
      effects?.[0]?.type === "interaction" ? effects[0].interaction : null,
    ).toEqual({
      class: "unit-invoke",
      payload: { kind: "string", value: "{}" },
    });
  });

  it("gives one effect per call, however much the call hands over", () => {
    const effects = runInvoke(
      invokes(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { FunctionName: "worker" } },
      }),
    );
    expect(effects).toHaveLength(1);
  });

  it("takes the function out of an ARN, so two accounts spell one name", () => {
    const effects = runInvoke(
      invokes(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: {
          0: {
            FunctionName:
              "arn:aws:lambda:us-east-1:123456789012:function:worker",
          },
        },
      }),
    );
    expect(unitsOf(effects)).toEqual(["worker"]);
  });

  it("keeps the env-var reference a deploy-time name arrives as", () => {
    const effects = runInvoke(
      invokes(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { FunctionName: "{WORKER_FUNCTION}" } },
      }),
    );
    expect(unitsOf(effects)).toEqual(["{WORKER_FUNCTION}"]);
  });

  it("records the call with no unit rather than dropping it", () => {
    const effects = runInvoke(
      invokes(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { Payload: "{}" } },
      }),
    );
    expect(unitsOf(effects)).toEqual([null]);
  });

  it("tries each property the library may state the unit on, in order", () => {
    const effects = runInvoke(
      invokes({ named: ["FunctionName", "Target"] }),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { Target: "worker" } },
      }),
    );
    expect(unitsOf(effects)).toEqual(["worker"]);
  });

  it("says nothing when the call states no input at all", () => {
    expect(
      runInvoke(invokes(), callOps({ method: "send", from: ["tapedeck"] })),
    ).toBeNull();
  });

  it("leaves the payload off when the pack does not say where it is", () => {
    const effects = runInvoke(
      invokesWithNoPayload(),
      callOps({
        method: "send",
        from: ["tapedeck"],
        values: { 0: { FunctionName: "worker", Payload: "{}" } },
      }),
    );
    expect(
      effects?.[0]?.type === "interaction" ? effects[0].interaction : null,
    ).toEqual({ class: "unit-invoke" });
  });
});
