import { Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import {
  constructedFrom,
  declaredBy,
  global,
  imported,
  typed,
} from "@suss/recognize";
import { factCallOps } from "@suss/recognize/ops";
import { GLOBAL_MODULE } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { callOpsFor } from "./callOps.js";
import { factSourceFor, readOpsAt, statedFactKey } from "./factSource.js";

import type {
  AstCapableValueOps,
  CallOps,
  PatternPack,
  ValueOps,
} from "@suss/extractor";
import type { CallExpression, Project } from "ts-morph";

const LIBRARY = `
  export default class Deck {
    play(track: string, options?: unknown, loud?: boolean, times?: number): Promise<void>;
    run(statement: unknown): Promise<void>;
  }
  export declare function sql(parts: TemplateStringsArray, ...values: unknown[]): unknown;
`;

const SOURCE = `
  import Deck, { sql } from "tapedeck";

  const deck = new Deck();
  const key = "volume";
  const draft = { name: "draft", loop: "always" };
  const options = { ...draft, name: "intro", [key]: 3, tags: ["a", "b"] };
  var ring = { ...ring, name: "ring" };

  function makeDeck() {
    return new Deck();
  }

  export async function play(id: string) {
    await deck.play("intro", options, true, 0);
    await makeDeck().run(sql\`SELECT * FROM tracks WHERE id = \${id}\`);
    await deck.play("ring", ring);
  }
`;

/**
 * Both kinds of ops for each call in the fixture, in source order. A
 * function the run reaches as a library gets no import check from the
 * store, so `storeImports: false` builds the ops the way it gets them.
 */
function bothOps({ storeImports = true, source = SOURCE } = {}): {
  fromNodes: CallOps;
  fromFacts: CallOps | null;
}[] {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/tapedeck/package.json",
    JSON.stringify({ name: "tapedeck", types: "index.d.ts" }),
  );
  project.createSourceFile("/node_modules/tapedeck/index.d.ts", LIBRARY);
  const file = project.createSourceFile("/repo.ts", source);
  const store = new ResolutionStore();
  const originatesFrom = storeImports
    ? (value: Node, module: string): boolean =>
        store.importOriginsOf(value, [module]).length > 0
    : undefined;
  const calls: CallExpression[] = [];
  file.forEachDescendant((node) => {
    if (Node.isCallExpression(node)) {
      calls.push(node);
    }
  });
  return calls.map((call) => ({
    fromNodes: callOpsFor(call, {
      resolve: (value) => store.resolveWrittenValue(value),
      resolution: store,
      ...(originatesFrom === undefined ? {} : { originatesFrom }),
      anchorCallsOf: (value, matches) => store.anchorCallsOf(value, matches),
    }),
    fromFacts: factCallOps(
      statedFactKey(call, store),
      factSourceFor(store, originatesFrom),
    ),
  }));
}

/** The answers a pack would read off one call. */
function answers(ops: CallOps | null) {
  const value = ops?.valueAt(1);
  return {
    method: ops?.method(),
    callee: ops?.calleeText(),
    count: ops?.argumentCount(),
    track: ops?.nameAt(0, "nothing"),
    loud: ops?.valueAt(2)?.flag(),
    times: ops?.valueAt(3)?.flag(),
    entries: value?.entries("nothing").map((entry) => entry.key),
    tags: value
      ?.property("tags")
      ?.items()
      .map((item) => item.text()),
    name: ops?.propertyAt(1, "name", "nothing"),
    loop: ops?.propertyAt(1, "loop", "nothing"),
    missing: value?.property("missing"),
    constructed: ops?.receiverIsFrom(constructedFrom("tapedeck")),
    declared: ops?.receiverIsFrom(declaredBy("tapedeck")),
    anchor: ops?.anchorCall?.(constructedFrom("tapedeck"))?.calleeText(),
    receiver: ops?.receiver()?.calleeText(),
    statement: ops?.valueAt(0)?.parts(),
    holes: ops
      ?.valueAt(0)
      ?.interpolated?.()
      .map((hole) => hole.asArg()),
  };
}

describe("the fact source", () => {
  it("gives a declared pack the same answers the node ops give", () => {
    const calls = bothOps();

    expect(calls.length).toBeGreaterThan(1);
    for (const { fromNodes, fromFacts } of calls) {
      expect(answers(fromFacts)).toEqual(answers(fromNodes));
    }
  });

  it("reads a call's arguments, its receiver's construction and a tagged statement", () => {
    const [played, ran] = bothOps().filter(
      ({ fromNodes }) => fromNodes.method() !== null,
    );

    expect(answers(played?.fromFacts ?? null)).toMatchObject({
      method: "play",
      track: "intro",
      loud: true,
      times: false,
      entries: ["name", "loop", "volume", "tags"],
      tags: ["a", "b"],
      name: "intro",
      loop: "always",
      constructed: true,
      declared: true,
    });
    expect(answers(ran?.fromFacts ?? null)).toMatchObject({
      method: "run",
      statement: ["SELECT * FROM tracks WHERE id = ", ""],
    });
  });

  it("gives each item of a list written at the call as written, through a cast, and nothing for a name", () => {
    const listed = bothOps({
      source: `
        export function sync(items: string[]) {
          track(["a", ...items]);
          track(["b"] as const);
          track(items);
        }
      `,
    }).map(({ fromFacts }) => fromFacts?.valueAt(0)?.writtenItems?.());

    expect(listed).toEqual([['"a"', "...items"], ['"b"'], null]);
  });

  it("reads null and undefined as the literal for no value, and zero as none", () => {
    const written = bothOps({
      source: `
        export function sync() {
          track(null);
          track(undefined);
          track(0);
        }
      `,
    }).map(({ fromFacts }) => fromFacts?.valueAt(0)?.nothing?.());

    expect(written).toEqual([true, true, false]);
  });

  it("reads an object that spreads itself once", () => {
    const [, , ringed] = bothOps().filter(
      ({ fromNodes }) => fromNodes.method() !== null,
    );

    expect(answers(ringed?.fromFacts ?? null)).toMatchObject({
      entries: ["name"],
      name: "ring",
      missing: null,
    });
  });

  it("finds the construction behind a receiver through the file's import when the store's check is missing", () => {
    const anchorsOf = (storeImports: boolean) =>
      bothOps({ storeImports })
        .filter(({ fromNodes }) => fromNodes.method() !== null)
        .map(({ fromNodes, fromFacts }) => [
          answers(fromNodes).anchor,
          answers(fromFacts).anchor,
        ]);
    const anchors = anchorsOf(false);

    expect(anchors[0]).toEqual(["Deck", "Deck"]);
    expect(anchors).toEqual(anchorsOf(true));
  });
});

const SHAPES = `
  import Deck from "tapedeck";

  const deck = new Deck();
  const users = ["a", "b"];
  const toRow = (user: string) => ({ name: user });
  function makeRow() {
    return { made: 1, kind: "row" };
  }
  function pick(flag: boolean) {
    if (flag) {
      return { a: 1 };
    }
    return { b: 2 };
  }
  const kept = users.map((user) => {
    const row = { viaName: user };
    return row;
  });

  export async function play(flag: boolean) {
    await deck.play("inline", users.map((user) => ({ inline: user })));
    await deck.play("named", users.map(toRow));
    await deck.play("kept", kept);
    await deck.play("made", makeRow());
    await deck.play("spread", { ...makeRow(), extra: 2 });
    await deck.play("twice", pick(flag));
    await deck.play("each", users.forEach((user) => ({ no: user })));
    await deck.play("built", new Deck());
  }
`;

/** What a pack reading a payload's shape gets off the second argument of each `play`. */
function shapesRead(ops: CallOps | null) {
  const value = ops?.valueAt(1);
  return {
    track: ops?.nameAt(0, "nothing"),
    items: value
      ?.items()
      .map((item) => item.entries("nothing").map((entry) => entry.key)),
    entries: value?.entries("nothing").map((entry) => entry.key),
    kind: ops?.propertyAt(1, "kind", "nothing"),
    text: value?.text(),
  };
}

describe("the runtime's globals, read by both kinds of ops", () => {
  const STREAMS = ["process.stdout", "process.stderr"];
  const WRITES = `
    function say(out, line: string) {
      out.write(line);
    }
    function report(sink: Console, stream: NodeJS.WriteStream) {
      sink.log("x");
      stream.write("y");
    }
    export function run() {
      console.log({ a: 1 });
      process.stdout.write("b" as string);
      say(process.stderr, "c");
      setTimeout(() => null);
    }
  `;

  /** What the stream-write ending asks of one call. */
  function asked(ops: CallOps | null) {
    return {
      callee: ops?.calleeText(),
      global: ops?.receiverGlobal?.(["console", ...STREAMS]),
      bare: ops?.isFrom(global("setTimeout")),
      console: ops?.receiverIsFrom(
        typed({ from: [GLOBAL_MODULE], named: ["Console"] }),
      ),
      shape: ops?.valueAt(0)?.shape?.()?.type,
    };
  }

  function bothAsked() {
    const project = createTestProject();
    const file = project.createSourceFile("/cli.ts", WRITES);
    const streams: PatternPack = {
      name: "streams",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [],
      terminals: [],
      inputMapping: { type: "positionalParams", params: [] },
      streamObjects: STREAMS,
    };
    const store = ResolutionStore.forPacks([streams]);
    return file.getDescendantsOfKind(SyntaxKind.CallExpression).map((call) => ({
      fromNodes: asked(callOpsFor(call, { resolution: store })),
      fromFacts: asked(
        factCallOps(statedFactKey(call, store), factSourceFor(store)),
      ),
    }));
  }

  it("answers the same from the facts as from the nodes", () => {
    for (const { fromNodes, fromFacts } of bothAsked()) {
      expect(fromFacts).toEqual(fromNodes);
    }
  });

  it("takes a spelled global, a stream passed in, an annotated Console and a bare call", () => {
    const byCallee = new Map(
      bothAsked().map(({ fromFacts }) => [fromFacts.callee, fromFacts]),
    );

    expect(byCallee.get("console.log")).toMatchObject({
      global: "console",
      shape: "record",
    });
    expect(byCallee.get("process.stdout.write")).toMatchObject({
      global: "process.stdout",
    });
    expect(byCallee.get("out.write")?.global).toBe("process.stderr");
    expect(byCallee.get("sink.log")).toMatchObject({
      global: undefined,
      console: true,
    });
    expect(byCallee.get("stream.write")?.console).toBe(false);
    expect(byCallee.get("setTimeout")?.bare).toBe(true);
    expect(byCallee.get("console.log")?.bare).toBe(false);
  });

  it("reads a name the program binds as that binding, not as the global", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/timers.ts",
      `
        import { setTimeout } from "node:timers/promises";
        export async function run() {
          (setInterval)(() => null, 5);
          await setTimeout(10);
        }
      `,
    );
    const store = ResolutionStore.forPacks([]);
    const asked = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => {
        const global = {
          origin: "global",
          paths: ["setTimeout", "setInterval"],
        } as const;
        return [
          callOpsFor(call, { resolution: store }).isFrom(global),
          factCallOps(statedFactKey(call, store), factSourceFor(store))?.isFrom(
            global,
          ),
        ];
      });
    expect(asked).toEqual([
      [true, true],
      [false, false],
    ]);
  });
});

const CONSUMER = `
  import type { SQSRecord } from "aws-lambda";
  declare function use(...values: unknown[]): void;
  declare const event: { Records: Array<{ body: string }> };

  export function handler() {
    for (const record of event.Records) {
      const text = record.body;
      const order = JSON.parse(text);
      order.seen = 1;
      use(order.id, order.toString(), order["kind"]);
      const { lines, ...rest } = order;
    }
    const records = event.Records;
    records.forEach((message) => use(JSON.parse(message["body"]).kind));
    for (const { body } of event.Records) use(JSON.parse(body));
    use(JSON.stringify(event));
  }

  export function readOne(record: SQSRecord) {
    const { id } = JSON.parse(record.body) as { id: string };
    return id;
  }
`;

const SQS_RECORD = typed({ from: ["aws-lambda"], named: ["SQSRecord"] });

/** What the receive asks of one call's decode: the read the payload is, and what that read is off. */
function receiveAnswers(ops: CallOps | null) {
  const decoded = ops?.decodes?.() ?? null;
  const body = decoded?.value.read?.() ?? null;
  const collection = body?.object.element?.() ?? null;
  return {
    codec: decoded?.codec ?? null,
    key: body?.key ?? null,
    typed: body?.object.typed?.(SQS_RECORD) ?? null,
    collection: collection?.read?.()?.key ?? null,
    keys: decoded?.result.keysRead?.() ?? null,
  };
}

describe("a receive's questions, read by both kinds of ops", () => {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/@types/aws-lambda/package.json",
    JSON.stringify({ name: "@types/aws-lambda", types: "index.d.ts" }),
  );
  project.createSourceFile(
    "/node_modules/@types/aws-lambda/index.d.ts",
    "export interface SQSRecord { body: string }",
  );
  const file = project.createSourceFile("/consumer.ts", CONSUMER);
  const store = new ResolutionStore();
  const decodes = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText().startsWith("JSON."));
  const read = decodes.map((call) => ({
    fromNodes: receiveAnswers(
      callOpsFor(call, {
        resolve: (value) => store.resolveWrittenValue(value),
        resolution: store,
      }),
    ),
    fromFacts: receiveAnswers(
      factCallOps(statedFactKey(call, store), factSourceFor(store)),
    ),
  }));

  it("gives the same answers either way", () => {
    for (const { fromNodes, fromFacts } of read) {
      expect(fromFacts).toEqual(fromNodes);
    }
  });

  it("reads a body kept in a name, a batch kept in a name, and a typed helper's record, and leaves a record taken apart in a loop's head unread", () => {
    expect(read.map(({ fromFacts }) => fromFacts)).toEqual([
      {
        codec: "json",
        key: "body",
        typed: false,
        collection: "Records",
        keys: ["id", "kind", "lines"],
      },
      {
        codec: "json",
        key: "body",
        typed: false,
        collection: "Records",
        keys: ["kind"],
      },
      { codec: "json", key: null, typed: null, collection: null, keys: [] },
      { codec: null, key: null, typed: null, collection: null, keys: null },
      {
        codec: "json",
        key: "body",
        typed: true,
        collection: null,
        keys: ["id"],
      },
    ]);
  });
});

describe("a mapped list and a project call, read by both kinds of ops", () => {
  const played = () =>
    bothOps({ source: SHAPES }).filter(
      ({ fromNodes }) => fromNodes.method() === "play",
    );

  it("reads the same shapes off the facts as off the nodes", () => {
    const calls = played();

    expect(calls).toHaveLength(8);
    for (const { fromNodes, fromFacts } of calls) {
      expect(shapesRead(fromFacts)).toEqual(shapesRead(fromNodes));
    }
  });

  it("reads a mapped list as the one value its callback returns, and a project call as the value it returns", () => {
    const read = played().map(({ fromFacts }) => shapesRead(fromFacts));
    const byTrack = new Map(read.map((one) => [one.track, one]));

    expect(byTrack.get("inline")?.items).toEqual([["inline"]]);
    expect(byTrack.get("named")?.items).toEqual([["name"]]);
    expect(byTrack.get("kept")?.items).toEqual([["viaName"]]);
    expect(byTrack.get("made")).toMatchObject({
      entries: ["made", "kind"],
      kind: "row",
      text: null,
    });
    expect(byTrack.get("spread")?.entries).toEqual(["made", "kind", "extra"]);
    expect(byTrack.get("twice")).toMatchObject({ entries: [], kind: null });
    expect(byTrack.get("each")?.items).toEqual([]);
    expect(byTrack.get("built")).toMatchObject({ entries: [], items: [] });
  });
});

const VALUES = `
  import { Chip as Tag } from "./chip";
  import * as kit from "./chip";

  const kind = "primary";
  function keep<T>(value: T): T {
    return value;
  }
  function makeRender() {
    return () => null;
  }
  const options = keep({
    label: \`\${kind} x\`,
    count: 2,
    tag: Tag,
    kit,
    local: kind,
    member: kit.Chip,
    render: makeRender(),
    inline: () => 1,
  });

  register(options);
`;

/** The object `register` is handed, as the value ops over the facts read it. */
function registered(): ValueOps | null {
  const project = createTestProject();
  project.createSourceFile("/chip.ts", "export function Chip() {}");
  const file = project.createSourceFile("/use.ts", VALUES);
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((found) => found.getExpression().getText() === "register");
  if (call === undefined) {
    throw new Error("no call to register");
  }
  const store = new ResolutionStore();
  const ops = factCallOps(statedFactKey(call, store), factSourceFor(store));
  return ops?.valueAt(0)?.object?.() ?? null;
}

describe("the fact source's value members", () => {
  it("follows a name through a call that returns its argument to the object", () => {
    expect(
      registered()
        ?.entries("nothing")
        .map((entry) => entry.key),
    ).toEqual([
      "label",
      "count",
      "tag",
      "kit",
      "local",
      "member",
      "render",
      "inline",
    ]);
  });

  it("settles a template and a number the evaluator folds", () => {
    const options = registered();

    expect(options?.property("label")?.evaluated?.()).toBe("primary x");
    expect(options?.property("count")?.evaluated?.()).toBe(2);
    expect(options?.property("tag")?.evaluated?.()).toBeNull();
  });

  it("gives the specifier of the import statement a name is bound to, and nothing for any other value", () => {
    const options = registered();
    const importOf = (name: string) =>
      options?.property(name)?.importedFrom?.() ?? null;

    expect(importOf("tag")).toBe("./chip");
    expect(importOf("kit")).toBe("./chip");
    expect(importOf("local")).toBeNull();
    expect(importOf("member")).toBeNull();
    expect(importOf("label")).toBeNull();
  });

  it("finds a function written in place, and the one a factory call gives back", () => {
    const options = registered();
    const functionOf = (name: string) =>
      options?.property(name)?.function?.()?.source?.() ?? null;

    expect(functionOf("inline")).toBe("() => 1");
    expect(functionOf("render")).toBe("() => null");
    expect(functionOf("label")).toBeNull();
  });

  it("hands out the node a value was read at, as it was written", () => {
    const tag = registered()?.property("tag") as AstCapableValueOps | undefined;

    expect(tag?.source?.()).toBe("Tag");
    expect(Node.isIdentifier(tag?.ast() as Node)).toBe(true);
  });
});

const REQUESTS = `
  import api, * as whole from "relay";
  import { send } from "relay";

  const HOST = "https://api.example.com";

  export class Resource {
    constructor(private base: string) {}

    list() {
      return api.get(\`\${HOST}/v1\${this.base}\`);
    }
  }

  export const users = new Resource("/users");
  export const orders = new Resource("/orders");

  export function relative(local: { get(path: string): void }) {
    whole.get("/whole");
    local.get("/local");
    api("/called");
    send("/sent");
  }
`;

/** The ops over the facts for each call in the request fixture, by its source. */
function requestCalls(): Map<string, CallOps> {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/relay/package.json",
    JSON.stringify({ name: "relay", types: "index.d.ts" }),
  );
  project.createSourceFile(
    "/node_modules/relay/index.d.ts",
    `declare function api(path: string): void;
     declare namespace api { function get(path: string): void; }
     export default api;
     export declare function get(path: string): void;
     export declare function send(path: string): void;`,
  );
  const file = project.createSourceFile("/requests.ts", REQUESTS);
  const store = new ResolutionStore();
  const source = factSourceFor(store);
  const found = new Map<string, CallOps>();
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const ops = factCallOps(statedFactKey(call, store), source);
    if (ops !== null) {
      found.set(call.getExpression().getText(), ops);
    }
  }
  return found;
}

describe("the fact source's request reads", () => {
  it("reads a URL's path and host, and the path each construction of the class gives it", () => {
    const listed = requestCalls().get("api.get");
    const url = listed?.valueAt(0);
    const sites = listed?.constructionSites?.() ?? [];

    expect(url?.url?.()).toEqual({
      path: "/v1{base}",
      host: "api.example.com",
    });
    expect(sites).toHaveLength(2);
    expect(sites.map((site) => url?.url?.(site)?.path)).toEqual([
      "/v1/users",
      "/v1/orders",
    ]);
  });

  it("gives no constructions for a call outside a class, and no host for a relative URL", () => {
    const sent = requestCalls().get("send");

    expect(sent?.constructionSites?.()).toEqual([]);
    expect(sent?.valueAt(0)?.url?.()).toEqual({
      path: "/sent",
      host: undefined,
    });
  });

  it("settles a default import and a namespace import by the export each binds", () => {
    const calls = requestCalls();
    const settled = (callee: string, named: string) =>
      calls
        .get(callee)
        ?.receiverSettledFrom?.(imported({ from: ["relay"], named: [named] }));

    expect(settled("api.get", "default")).toBe(true);
    expect(settled("whole.get", "default")).toBe(false);
    expect(settled("whole.get", "*")).toBe(true);
    expect(settled("local.get", "default")).toBe(false);
  });

  it("still reads a callee's export only for a named import", () => {
    const calls = requestCalls();

    expect(calls.get("send")?.calleeImport?.(["relay"])).toBe("send");
    expect(calls.get("api")?.calleeImport?.(["relay"])).toBeNull();
  });
});

const READS = `
  declare const settings: Record<string, string>;
  declare function run(): Promise<number>;
  export async function finish(key: string) {
    process.exitCode = await run();
    process.exitCode += 1;
    const { "A-B": quoted, [key]: computed, PLAIN = "p", ...rest } = settings;
    return [quoted, computed, PLAIN, rest, settings.HOST ?? "localhost"];
  }
`;

/** The read ops at the node written as `text`, the one a declaration takes apart when `destructured` says so. */
function readAt(text: string, destructured = false) {
  const project = createTestProject();
  const file = project.createSourceFile("/reads.ts", READS);
  const node = file
    .getDescendants()
    .find(
      (one) => one.getText() === text && (!destructured || isDestructured(one)),
    );
  if (node === undefined) {
    throw new Error(`no node ${text}`);
  }
  return readOpsAt(node, new ResolutionStore());
}

/** Whether the node is the value a variable declaration takes apart. */
function isDestructured(node: Node): boolean {
  const declaration = node.getParent();
  return (
    Node.isVariableDeclaration(declaration) &&
    declaration.getInitializer() === node
  );
}

describe("the fact source's read members", () => {
  it("states the value a plain = assigns, as written, and none for +=", () => {
    expect(readAt("process.exitCode").assigned()?.source?.()).toBe(
      "await run()",
    );
    expect(
      readAt("process.exitCode += 1")
        .readsOff()
        .map((site) => site.assigned()),
    ).toEqual([]);
  });

  it("reads off a destructured value the entries a binding names, and leaves out a computed key and the rest", () => {
    const reads = readAt("settings", true).readsOff();
    expect(reads.map((site) => [site.entry(), site.defaulted()])).toEqual([
      ["A-B", false],
      ["PLAIN", true],
    ]);
    expect(reads[1]?.fallback()?.evaluated?.()).toBe("p");
  });

  it("reads the entries a binding names through a cast or parentheses around the value", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/cast.ts",
      [
        "interface Order { id: string; total: number }",
        "declare function parse(text: string): unknown;",
        "export function read(text: string) {",
        "  const { id, total: amount } = parse(text) as Order;",
        "  const kind = (parse(text) as { kind: string })['kind'];",
        "  return [id, amount, kind];",
        "}",
      ].join("\n"),
    );
    const store = new ResolutionStore();
    const callsOf = file
      .getDescendants()
      .filter((one) => one.getText() === "parse(text)");
    expect(
      callsOf.map((call) =>
        readOpsAt(call, store)
          .readsOff()
          .map((site) => site.entry()),
      ),
    ).toEqual([["id", "total"], ["kind"]]);
  });

  it("says a read falls back to what follows ?? and which object it is off", () => {
    const read = readAt("settings.HOST");
    expect(read.entry()).toBe("HOST");
    expect(read.defaulted()).toBe(true);
    expect(read.fallback()?.evaluated?.()).toBe("localhost");
    expect(read.objectPath(["settings", "process"])).toBe("settings");
    expect(read.readsFilledIn(global("process.env"))).toEqual([]);
  });

  it("reads no entry at a call, and nothing is off it", () => {
    const call = readAt("run()");
    expect(call.entry()).toBeUndefined();
    expect(call.isOff(global("run"))).toBe(false);
  });
});

const HELPERS = `
  declare function unknown(name: string): string;
  function need(name: string) {
    return process.env[name] ?? "";
  }
  function viteNeed(name: string) {
    return import.meta.env[name];
  }
  function forward(key: string) {
    return need(key);
  }
  function makeReader(prefix: string) {
    return (name: string) => need(prefix + name);
  }
  const read = makeReader("X_");
  export function reads(key: string) {
    return [need("G"), forward(key), viteNeed("V"), read("Y"), unknown("Z"), need()];
  }
`;

/** A store that knows the environment objects Node and Vite give a program. */
function environmentStore(project: Project): ResolutionStore {
  const environment: PatternPack = {
    name: "environment",
    languages: ["typescript"],
    protocol: "in-process",
    discovery: [],
    terminals: [],
    inputMapping: { type: "positionalParams", params: [] },
    environmentObjects: ["process.env", "import.meta.env"],
  };
  const store = ResolutionStore.forPacks([environment]);
  store.notePossibleCallers(project.getSourceFiles());
  return store;
}

describe("the reads a helper's call decides the key of", () => {
  function readsAt(source: string, file: string, call: string, path: string) {
    const project = createTestProject();
    const sourceFile = project.createSourceFile(file, source);
    const store = environmentStore(project);
    const node = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getText() === call);
    if (node === undefined) {
      throw new Error(`no call ${call}`);
    }
    return (readOpsAt(node, store).readsFilledIn(global(path)) ?? []).map(
      ({ entries, site }) => [entries, site.objectPath([path])],
    );
  }

  it("takes the key from the argument, off the object the site reads", () => {
    expect(readsAt(HELPERS, "/env.ts", 'need("G")', "process.env")).toEqual([
      [["G"], "process.env"],
    ]);
    expect(readsAt(HELPERS, "/env.ts", 'need("G")', "import.meta.env")).toEqual(
      [],
    );
    expect(
      readsAt(HELPERS, "/env.ts", 'viteNeed("V")', "import.meta.env"),
    ).toEqual([[["V"], "import.meta.env"]]);
  });

  it("leaves a key the caller's own parameter passes on to the caller's callers, unread when nobody says it", () => {
    expect(readsAt(HELPERS, "/env.ts", "need(key)", "process.env")).toEqual([]);
    expect(readsAt(HELPERS, "/env.ts", "forward(key)", "process.env")).toEqual([
      [null, "process.env"],
    ]);
  });

  it("puts the key together through a helper that a factory made", () => {
    expect(readsAt(HELPERS, "/env.ts", 'read("Y")', "process.env")).toEqual([
      [["X_Y"], "process.env"],
    ]);
  });

  it("finds none at a call of something nothing defines, or one that leaves the key out", () => {
    expect(
      ['unknown("Z")', "need()"].flatMap((call) =>
        readsAt(HELPERS, "/env.ts", call, "process.env"),
      ),
    ).toEqual([]);
  });

  it("reads a helper's own body when the store states nothing for its file", () => {
    const knobs = `
      const envInt = (name: string, fallback: number): number => {
        const raw = process.env[name];
        return raw === undefined ? fallback : Number.parseInt(raw, 10);
      };
      const runs = envInt("FUZZ_RUNS", 60);
    `;
    expect(
      readsAt(
        knobs,
        "/knobs.test.ts",
        'envInt("FUZZ_RUNS", 60)',
        "process.env",
      ),
    ).toEqual([[["FUZZ_RUNS"], "process.env"]]);
  });
});

const REACHED = `
  export function portFrom(env: NodeJS.ProcessEnv = process.env) {
    return env.PORT;
  }
  function hostFrom(source: NodeJS.ProcessEnv) {
    return source.HOST;
  }
  export const host = hostFrom(process.env);
  const settings = { PORT: "1" };
  export const port = settings.PORT;
  export const self = this.PORT;
`;

describe("the environment a name is reached by", () => {
  it("is the one a parameter defaults to or a caller hands it, and none for anything else", () => {
    const project = createTestProject();
    const file = project.createSourceFile("/reached.ts", REACHED);
    const store = environmentStore(project);
    const pathAt = (text: string) => {
      const node = file
        .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
        .find((one) => one.getText() === text);
      return node === undefined
        ? "no site"
        : readOpsAt(node, store).objectPath(["process.env", "import.meta.env"]);
    };

    expect(
      ["env.PORT", "source.HOST", "settings.PORT", "this.PORT"].map(pathAt),
    ).toEqual(["process.env", "process.env", undefined, undefined]);
  });
});

const ALWAYS_RETURNS_SOURCE = `
  declare function ambient(s: number): boolean;
  export const exprArrow = (s: number) => true;
  export const blockReturn = (s: number) => {
    return true;
  };
  export const nestedBlock = (s: number) => {
    {
      return true;
    }
  };
  export const ifElseBoth = (s: number) => {
    if (s < 500) {
      return true;
    } else {
      return false;
    }
  };
  export const ifWithoutElse = (s: number) => {
    if (s < 500) {
      return true;
    }
  };
  export const bareReturn = (s: number) => {
    if (s < 500) {
      return;
    }
    return true;
  };
  export const throwsInside = (s: number) => {
    if (s >= 500) {
      throw new Error("boom");
    }
    return true;
  };
  export const innerThrowIgnored = (s: number) => {
    const nested = () => {
      throw new Error("inner");
    };
    void nested;
    return true;
  };
  export const notAFunction = 42;
  export const refs = [
    ambient,
    exprArrow,
    blockReturn,
    nestedBlock,
    ifElseBoth,
    ifWithoutElse,
    bareReturn,
    throwsInside,
    innerThrowIgnored,
    notAFunction,
  ];
`;

describe("alwaysReturns on TypeScript functions", () => {
  it("distinguishes functions that return a value on every path from those that throw, fall off, or are not functions", () => {
    const project = createTestProject();
    const file = project.createSourceFile("/always.ts", ALWAYS_RETURNS_SOURCE);
    const store = new ResolutionStore();
    const source = factSourceFor(store);
    const check = (name: string): boolean => {
      const decl = file.getVariableDeclaration(name);
      if (decl !== undefined) {
        const init = decl.getInitializerOrThrow();
        return source.alwaysReturns?.(statedFactKey(init, store)) ?? false;
      }
      const fn = file.getFunctionOrThrow(name);
      return source.alwaysReturns?.(statedFactKey(fn, store)) ?? false;
    };

    expect(check("exprArrow")).toBe(true);
    expect(check("blockReturn")).toBe(true);
    expect(check("nestedBlock")).toBe(true);
    expect(check("ifElseBoth")).toBe(true);
    expect(check("innerThrowIgnored")).toBe(true);
    expect(check("ifWithoutElse")).toBe(false);
    expect(check("bareReturn")).toBe(false);
    expect(check("throwsInside")).toBe(false);
    expect(check("notAFunction")).toBe(false);
    expect(check("ambient")).toBe(false);
  });
});
