/**
 * Whether the cache notices each edit that changes what the facts say
 * about an import. A rule can start to use a fact at any time, so an edit
 * counts here even when suss gives the same answer after it today.
 *
 * A failure means the hash in the adapter's `callers/` leaves something
 * out. `node randomFactEdits.mjs` runs more edits at any seed.
 */

import fs from "node:fs";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FACT_DIRECTIONS } from "./factDirections.js";
import {
  ComparedProject,
  describeMissed,
  runFactEdits,
} from "./factsAgainstHash.js";
import { arbEdit, type Files } from "./statementEdits.js";

const SEED = 7;
const EDITS = 1000;

describe("the hash for an import after a random edit", () => {
  it("changes whenever the facts that lead from the import do", () => {
    const { changed, missed } = runFactEdits(
      fc.sample(arbEdit, { numRuns: EDITS, seed: SEED }),
    );
    expect(missed.map(describeMissed)).toEqual([]);
    // With no facts compared, nothing would ever be missed.
    expect(changed).toBeGreaterThan(EDITS / 4);
  });
});

const LIST = `import { useEffect } from "react";
export function List({ path }: { path: string }) {
  useEffect(() => { fetch(path, { method: "DELETE" }); }, []);
  return <p>list</p>;
}
`;
const SEND = `export function send(options: any) {
  return fetch(options.path, { method: "POST" });
}
`;
const REPO = `export class Repo {
  constructor(private base: string) {}
  load(id: string) { return fetch(\`\${this.base}/\${id}\`); }
}
`;
const LOAD = "export const load = (path: string) => () => fetch(path);\n";
const PATHS = 'const PATHS = ["/one"];\n';
/** Two routers of the app's own, which pass a handler different objects. */
const ROUTERS = `export const plain = () => ({
  get: (_path: string, run: any) => run({ done: (one: any) => one() }),
});
export const quiet = () => ({
  get: (_path: string, run: any) => run({ done: () => {} }),
});
`;

const page = (body: string, above = ""): Files => ({
  "called.tsx": LIST,
  "book.tsx": `import { List } from "./called";
${above}export function Page() { ${body} }
`,
});
const sending = (body: string, above = ""): Files => ({
  "called.tsx": SEND,
  "book.tsx": `import { send } from "./called";
${above}export async function book() { ${body} }
`,
});
const building = (body: string): Files => ({
  "called.tsx": REPO,
  "book.tsx": `import { Repo } from "./called";
export function book() { ${body} }
`,
});
const subclass = (member: string): Files => ({
  "called.tsx": REPO,
  "book.tsx": `import { Repo } from "./called";
export class Orders extends Repo {
  ${member}
  label() { return "orders"; }
}
const PLACE = "/one";
export const unrelated = () => 1;
`,
});
const handling = (body: string): Files => ({
  "called.tsx": LOAD,
  "routers.ts": ROUTERS,
  "book.tsx": `import { load } from "./called";
import { plain, quiet } from "./routers";
export const others = quiet();
export const orders = plain();
${body}
`,
});

interface NamedEdit {
  readonly files: Files;
  /** What the edit replaces, and what it writes there. */
  readonly edit?: readonly [string, string];
}

const NOTICED: Readonly<Record<string, NamedEdit>> = {
  "a constant in a prop": {
    files: page("return <List path={PATH} />;", 'const PATH = "/one";\n'),
  },
  "a prop's own text": { files: page('return <List path="/one" />;') },
  "a prop spread from an object": {
    files: page(
      "return <List {...props} />;",
      'const props = { path: "/one" };\n',
    ),
  },
  "a component under another name": {
    files: page('return <Shown path="/" />;', "const Shown: any = List;\n"),
    edit: ["any = List", "any = () => null"],
  },
  "a prop through a local": {
    files: page('const at = "/one"; return <List path={at} />;'),
  },

  "a field written before the call": {
    files: sending(
      'const options: any = {}; options.path = "/one"; send(options);',
    ),
  },
  "a field written in a branch": {
    files: sending(
      'const options: any = {}; if (Date.now()) { options.path = "/one"; } send(options);',
    ),
  },
  "a field written under another name": {
    files: sending(
      'const options: any = {}; const same = options; same.path = "/one"; return send(options);',
    ),
  },
  "a value picked in a condition": {
    files: sending('send({ path: Date.now() ? "/one" : "/late" });'),
  },
  "a value a loop gives": {
    files: sending("for (const path of PATHS) { send({ path }); }", PATHS),
  },
  "a value map gives": {
    files: sending("PATHS.map((path) => send({ path }));", PATHS),
  },
  "a value awaited in an argument": {
    files: sending(
      "send({ path: await where() });",
      'const where = async () => "/one";\n',
    ),
  },
  "a value destructured": {
    files: sending(
      "const { path } = PLACE; send({ path });",
      'const PLACE = { path: "/one" };\n',
    ),
  },
  "an argument through apply": {
    files: sending('send.apply(null, [{ path: "/one" }]);'),
  },
  "an argument through bind": {
    files: sending('return send.bind(null, { path: "/one" });'),
  },

  "a constructor's argument": {
    files: building('return new Repo("/one").load("1");'),
  },
  "a field set from outside": {
    files: building(
      'const repo: any = new Repo("/"); repo.base = "/one"; return repo.load("1");',
    ),
  },

  "a field a subclass sets": { files: subclass('base = "/one";') },
  "a field a subclass starts to set": {
    files: subclass("// base"),
    edit: ["// base", 'base = "/two";'],
  },
  "a constant in a field a subclass sets": { files: subclass("base = PLACE;") },
  "a field a subclass's constructor sets": {
    files: subclass('constructor() { super("/"); this.base = "/one"; }'),
    edit: ['this.base = "/one"', 'this.base = "/two"'],
  },
  "a field a subclass's method sets": {
    files: subclass('move() { this.base = "/one"; }'),
    edit: ['this.base = "/one"', 'this.base = "/two"'],
  },
  "a field an arrow in a method sets": {
    files: subclass('move() { [1].forEach(() => { this.base = "/one"; }); }'),
    edit: ['this.base = "/one"', 'this.base = "/two"'],
  },
  "a class that stops extending": {
    files: subclass(""),
    edit: [" extends Repo", ""],
  },

  "the router an inline handler goes to": {
    files: handling('orders.get("/", (res: any) => res.done(load("/one")));'),
    edit: ["orders.get", "others.get"],
  },
  "what makes the router": {
    files: handling('orders.get("/", (res: any) => res.done(load("/one")));'),
    edit: ["orders = plain()", "orders = quiet()"],
  },
  "the router a declared handler goes to": {
    files: handling(
      'function handle(res: any) { res.done(load("/one")); }\norders.get("/", handle);',
    ),
    edit: ["orders.get", "others.get"],
  },
  "what a function with a callback is given": {
    files: handling(
      'const go = (run: any) => run(load("/one"));\ngo((one: any) => one());',
    ),
    edit: ["go((one: any) => one())", "go(() => {})"],
  },
  "a call of what a local function stored": {
    files: handling(
      'const kept = new Map<string, any>();\nfunction keep(run: any) { kept.set("a", run); }\nkeep(load);\nexport const go = () => kept.get("a")("/one");',
    ),
  },
  "a router that a package no longer makes": {
    files: {
      "called.tsx": LOAD,
      "book.tsx": `import { Router } from "express";
import { load } from "./called";
const orders = Router();
orders.get("/", (_req, res) => res.json(load("/one")));
`,
    },
    edit: ["const orders = Router();\n", ""],
  },

  "the router whose handler passes on what it gets": {
    files: handling('orders.get("/", (res: any) => { load(res); });'),
    edit: ["orders = plain()", "orders = quiet()"],
  },
  "the router whose declared handler passes on what it gets": {
    files: handling(
      'function handle(res: any) { load(res); }\norders.get("/", handle);',
    ),
    edit: ["orders = plain()", "orders = quiet()"],
  },
  "a package's router whose handler passes on what it gets": {
    files: {
      "called.tsx": LOAD,
      "book.tsx": `import { Router } from "express";
import { load } from "./called";
function show(req: any) { load(req); }
const orders = Router();
orders.get("/", show);
`,
    },
    edit: ["const orders = Router();\n", ""],
  },
  "what a local function passes on": {
    files: handling('const open = (path: any) => load(path);\nopen("/one");'),
  },
  "what a component passes on": {
    files: page(
      'return <Row path="/one" />;',
      "const Row = ({ path }: any) => <List path={path} />;\n",
    ),
  },
  "a field written on another import that is given it": {
    files: handling("(plain as any).run = quiet;\n(plain as any)(load);"),
    edit: ["run = quiet", "run = others"],
  },
  "what a constructor passes on": {
    files: handling(
      'class Opened { constructor(path: any) { load(path); } }\nnew Opened("/one");',
    ),
  },
};

/** The hash counts these, though no fact leads to what they change yet. */
const WITHOUT_A_FACT: Readonly<Record<string, NamedEdit>> = {
  "super's argument": {
    files: subclass('constructor() { super("/one"); }'),
  },
  "an object assigned over": {
    files: sending(
      'const options: any = {}; Object.assign(options, { path: "/one" }); return send(options);',
    ),
  },
};

interface LeftOut extends NamedEdit {
  readonly facts: boolean;
  readonly because: string;
}

/** The cache doesn't notice these, for the reason given. */
const LEFT_OUT: Readonly<Record<string, LeftOut>> = {
  "another call that is given the same object": {
    files: sending(
      "const options: any = {}; fill(options); return send(options);",
    ),
    edit: ["fill(options)", "clear(options)"],
    facts: false,
    because:
      "Each call that gets `options` would be in the hash of every other one. A result that read `options` here depends on the whole file.",
  },
  "the path that a package's router gets": {
    files: {
      "called.tsx": LOAD,
      "book.tsx": `import { type Response, Router } from "express";
import { load } from "./called";
function show(_req: unknown, res: Response) { res.json(load("/")); }
const orders = Router();
orders.get("/one", show);
`,
    },
    facts: true,
    because: "Express passes `res` in, and that is the same for every path.",
  },
  "a function beside a subclass": {
    files: subclass(""),
    edit: ["() => 1", "() => 2"],
    facts: false,
    because: "Nothing in the class uses it.",
  },
  "a statement beside the call": {
    files: sending('console.log("/one"); return send({ path: "/" });'),
    facts: false,
    because: "It uses nothing that the call does.",
  },
};

function compared({ files, edit: [from, to] = ["/one", "/two"] }: NamedEdit) {
  const caller = files["book.tsx"] ?? "";
  const after = caller.replace(from, to);
  expect(after).not.toBe(caller);
  const found = new ComparedProject(files)
    .compare("book.tsx", after)
    .find(({ target }) => target === "called.tsx");
  return {
    facts: found?.factsChanged,
    noticed: found?.isNoticed,
  };
}

describe("an edit to a file that calls another", () => {
  it.each(Object.entries(NOTICED))("counts %s", (_, one) => {
    expect(compared(one)).toEqual({ facts: true, noticed: true });
  });

  it.each(Object.entries(WITHOUT_A_FACT))("counts %s", (_, one) => {
    expect(compared(one)).toEqual({ facts: false, noticed: true });
  });

  it.each(Object.entries(LEFT_OUT))("leaves out %s", (_, one) => {
    expect(compared(one)).toEqual({ facts: one.facts, noticed: false });
  });

  it("counts a type in a file whose names every file can use", () => {
    const classes =
      "declare class First { run(): void }\ndeclare class Last { run(): void }\n";
    const [only, ...others] = new ComparedProject({
      "globals.d.ts": `${classes}declare function find(): First;\n`,
    }).compare("globals.d.ts", `${classes}declare function find(): Last;\n`);
    expect(others).toEqual([]);
    expect(only).toMatchObject({ factsChanged: true, isNoticed: true });
  });
});

/** The facts listed for adapters, with the columns of each, that some TypeScript code can state. */
function listedFacts(): Map<string, number> {
  const [, section = ""] = fs
    .readFileSync(
      new URL("../../../../packages/resolution/DESIGN.md", import.meta.url),
      "utf8",
    )
    .split("## The facts an adapter supplies");
  const [listed = ""] = section.split(/^## /m);
  return new Map(
    listed.split(/^(?=[a-z]\w*\()/m).flatMap((entry): [string, number][] => {
      const [, name = "", columns = ""] = /^(\w+)\(([^)]*)\)/.exec(entry) ?? [];
      const [written = ""] = entry.split(/^(?:```|$)/m);
      const isOthers = /\((?:Python|Ruby|Python, Ruby)\)\s*$/.test(written);
      return name === "" || isOthers ? [] : [[name, columns.split(",").length]];
    }),
  );
}

describe("the direction of a fact", () => {
  it("is given for every fact with two columns or more", () => {
    const facts = listedFacts();
    // Every adapter states these two, whatever becomes of the rest.
    expect([facts.get("func"), facts.get("binds")]).toEqual([1, 2]);
    expect(
      [...facts].flatMap(([name, columns]) =>
        columns > 1 && FACT_DIRECTIONS[name] === undefined ? [name] : [],
      ),
    ).toEqual([]);
  });

  it("is only given for a fact that is listed", () => {
    const facts = listedFacts();
    expect(
      Object.keys(FACT_DIRECTIONS).filter((name) => !facts.has(name)),
    ).toEqual([]);
  });
});
