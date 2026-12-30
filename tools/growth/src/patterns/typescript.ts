import { CIRCLE_CLIENTS, circleSize } from "./circle.js";

import type { Files, Pattern } from "../types.js";

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: false,
      skipLibCheck: true,
    },
    include: ["src"],
  },
  null,
  2,
)}\n`;

function tsProject(files: Record<string, string>): Files {
  return {
    "tsconfig.json": TSCONFIG,
    ...files,
  };
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index);
}

export const TYPESCRIPT_PATTERNS: readonly Pattern[] = [
  {
    id: "commands-in-one-file/typescript",
    family: "commands-in-one-file",
    language: "typescript",
    description:
      "A command line program with N commands in one switch. Each calls the same helper, which reads names from the file, and one command imports a file whose path it works out.",
    packs: ["node"],
    baseN: 25,
    // `APP_URL`, and `process.argv[2]`, which suss reads as `argv` and `argv[2]`.
    expects: () => ({ variables: 3 }),
    generate: (n) => {
      const lines = [
        'import { join } from "node:path";',
        "const command = process.argv[2];",
        'let base = "http://localhost";',
        "if (process.env.APP_URL) base = process.env.APP_URL;",
        "async function api(path: string): Promise<any> {",
        "  const res = await fetch(base + path);",
        '  if (base === "" || !res.ok) throw new Error(base + path);',
        "  const body = await res.json();",
        "  if (body.errors) throw new Error(body.errors.map((one: any) => one.text));",
        "  return body;",
        "}",
        "switch (command) {",
        ...range(n).flatMap((i) => [
          `  case "c${i}": {`,
          `    const found${i} = await api("/c${i}");`,
          `    if (found${i}.empty) console.log("nothing in " + base);`,
          `    for (const one of found${i}.items) if (one.open) console.log(one.title);`,
          "    break;",
          "  }",
        ]),
        '  case "news": {',
        '    const news = await import(join(import.meta.dirname, "news.js"));',
        "    console.log(news.latest);",
        "    break;",
        "  }",
        "}",
        'console.log("done with " + base);',
      ];
      return tsProject({
        "package.json": '{ "name": "commands", "type": "module" }\n',
        "src/main.ts": `${lines.join("\n")}\n`,
        "src/news.ts": 'export const latest = "new";\n',
      });
    },
  },
  {
    id: "identity-reassign/typescript",
    family: "identity-reassign",
    language: "typescript",
    description:
      "A helper returning its argument, called from N functions as `options = withDefaults(options)`.",
    packs: ["fetch"],
    baseN: 10,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "function withDefaults(options: any) {",
        "  return options;",
        "}",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `export function call${i}() {`,
          '  let options: any = { method: "POST" };',
          "  options = withDefaults(options);",
          `  return fetch("https://api.example.com/item/${i}", options);`,
          "}",
        );
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "two-helpers-reassign/typescript",
    family: "two-helpers-reassign",
    language: "typescript",
    description:
      "Two helpers returning their argument wrapped around one value, called from N functions as `options = withDefaults(withHeaders(options))`.",
    packs: ["fetch"],
    baseN: 125,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "function withHeaders(options: any) {",
        "  return options;",
        "}",
        "function withDefaults(options: any) {",
        "  return options;",
        "}",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `export function call${i}() {`,
          '  let options: any = { method: "POST" };',
          "  options = withDefaults(withHeaders(options));",
          `  return fetch("https://api.example.com/item/${i}", options);`,
          "}",
        );
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "helper-many-callers/typescript",
    family: "helper-many-callers",
    language: "typescript",
    description:
      "One helper called from N places that each pass a different object literal.",
    packs: ["fetch"],
    baseN: 25,
    expects: (n) => ({ clients: n + 1, clientsWithPath: n === 1 ? 2 : n }),
    generate: (n) => {
      const lines = [
        "function sendRequest(cfg: { url: string; tag: string }) {",
        "  return fetch(cfg.url);",
        "}",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `export function caller${i}() {`,
          `  return sendRequest({ url: "https://api.example.com/r/${i}", tag: "t${i}" });`,
          "}",
        );
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "common-method-name/typescript",
    family: "common-method-name",
    language: "typescript",
    description:
      "A method `get` that reads the environment, called from N Express routes, and N other classes whose `get` methods call each other in a chain. The last one passes a name that suss can't read.",
    packs: ["express", "node"],
    baseN: 50,
    expects: (n) => ({ routes: n, variables: n }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        'import { currentTenant } from "tenants";',
        "const app = express();",
        "class Settings {",
        "  get(key: string) { return process.env[key]; }",
        "}",
        "",
      ];
      for (const i of range(n)) {
        // The tenant doesn't depend on `row`, so nobody further up the chain can say more about it.
        lines.push(
          `class Store${i} {`,
          "  get(row: Map<string, boolean>) {",
          '    if (row.get("closed") || row.get("hidden")) { return; }',
          i === 0
            ? "    new Settings().get(currentTenant());"
            : `    new Store${i - 1}().get(row);`,
          "  }",
          "}",
          `app.get("/r/${i}", (req, res) => {`,
          `  new Store${i}().get(req.app.locals.row);`,
          `  res.status(200).json({ value: new Settings().get("KEY_${i}") });`,
          "});",
          "",
        );
      }
      lines.push("export default app;");
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "return-chain/typescript",
    family: "return-chain",
    language: "typescript",
    description: "A chain of N functions that return one another's calls.",
    packs: ["axios"],
    baseN: 25,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        'import axios from "axios";',
        "",
        'function step0() { return axios.create({ baseURL: "https://api.example.com/v1" }); }',
      ];
      for (let i = 1; i < n; i++) {
        lines.push(`function step${i}() { return step${i - 1}(); }`);
      }
      lines.push(
        `const client = step${n - 1}();`,
        'export function load() { return client.get("/items"); }',
      );
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "routes-on-router/typescript",
    family: "routes-on-router",
    language: "typescript",
    description: "N Express routes registered on one router.",
    packs: ["express"],
    baseN: 40,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `app.get("/r/${i}", (_req, res) => { res.status(200).json({ id: ${i} }); });`,
        );
      }
      lines.push("export default app;");
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "same-method-name/typescript",
    family: "same-method-name",
    language: "typescript",
    description:
      "One Express app passed to `register` of 9N objects, where N of them register a route on it.",
    packs: ["express"],
    baseN: 30,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `const plugin${i} = { register(target: any) { target.get("/r/${i}", (_req: any, res: any) => { res.status(200).json({ id: ${i} }); }); } };`,
          `plugin${i}.register(app);`,
        );
      }
      for (const i of range(8 * n)) {
        lines.push(
          `const idle${i} = { register(_target: any) {} };`,
          `idle${i}.register(app);`,
        );
      }
      lines.push("export default app;");
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "mounted-routers/typescript",
    family: "mounted-routers",
    language: "typescript",
    description: "N Express routers mounted on one app.",
    packs: ["express"],
    baseN: 25,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `const router${i} = express.Router();`,
          `router${i}.get("/item", (_req, res) => { res.status(200).json({ part: ${i} }); });`,
          `app.use("/m${i}", router${i});`,
        );
      }
      lines.push("export default app;");
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "middleware-stack/typescript",
    family: "middleware-stack",
    language: "typescript",
    description: "N Express middleware functions registered ahead of routes.",
    packs: ["express"],
    baseN: 25,
    expects: (n) => ({
      routes: 4,
      middleware: n,
      handlerTransitions: 4 * (n + 1),
    }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `function mw${i}(_req: any, res: any, next: any) { if (res.headersSent) { res.status(401).end(); return; } next(); }`,
          `app.use(mw${i});`,
        );
      }
      for (const j of range(4)) {
        lines.push(
          `app.get("/route/${j}", (_req, res) => { res.status(200).json({ ok: ${j} }); });`,
        );
      }
      lines.push("export default app;");
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "shared-object/typescript",
    family: "shared-object",
    language: "typescript",
    description:
      "One shared object written to in N functions and read in N functions.",
    packs: ["fetch"],
    baseN: 25,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'const state = { url: "https://api.example.com/init", tag: "init" };',
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `export function write${i}() { state.url = "https://api.example.com/w/${i}"; }`,
        );
      }
      for (const i of range(n)) {
        lines.push(`export function read${i}() { return fetch(state.url); }`);
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "base-class-overrides/typescript",
    family: "base-class-overrides",
    language: "typescript",
    description:
      "N classes extending one base class whose method calls an overridden method.",
    packs: ["fetch"],
    baseN: 40,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        "class BaseClient {",
        '  endpoint(): string { return "https://api.example.com/base"; }',
        "  run() { return fetch(this.endpoint()); }",
        "}",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `class Client${i} extends BaseClient {`,
          `  override endpoint(): string { return "https://api.example.com/s/${i}"; }`,
          "}",
          `export function run${i}() { return new Client${i}().run(); }`,
        );
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "barrel-imports/typescript",
    family: "barrel-imports",
    language: "typescript",
    description: "N files importing helpers through one `index.ts` barrel.",
    packs: ["fetch"],
    baseN: 15,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const files: Record<string, string> = {};
      const exports: string[] = [];
      for (const i of range(n)) {
        files[`src/helpers/h${i}.ts`] =
          `export function url${i}() { return "https://api.example.com/h/${i}"; }\n`;
        exports.push(`export { url${i} } from "./h${i}.js";`);
        files[`src/consumers/c${i}.ts`] = [
          `import { url${i} } from "../helpers/index.js";`,
          `export function load${i}() { return fetch(url${i}()); }`,
          "",
        ].join("\n");
      }
      files["src/helpers/index.ts"] = `${exports.join("\n")}\n`;
      return tsProject(files);
    },
  },
  {
    id: "dispatch-table/typescript",
    family: "dispatch-table",
    language: "typescript",
    description:
      "A table of N functions called through a computed key from a route.",
    packs: ["express", "fetch"],
    baseN: 25,
    expects: (n) => ({ routes: 1, clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        "const handlers: Record<string, () => Promise<Response>> = {",
      ];
      for (const i of range(n)) {
        lines.push(
          `  k${i}: () => fetch("https://api.example.com/table/${i}"),`,
        );
      }
      lines.push(
        "};",
        'app.get("/dispatch/:kind", async (req, res) => {',
        "  const fn = handlers[req.params.kind];",
        "  if (fn) { await fn(); }",
        "  res.status(200).json({ ok: true });",
        "});",
        "export default app;",
      );
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "client-factory/typescript",
    family: "client-factory",
    language: "typescript",
    description: "N axios clients built by one factory function.",
    packs: ["axios"],
    baseN: 25,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'import axios from "axios";',
        "function makeClient(baseURL: string) { return axios.create({ baseURL }); }",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `const client${i} = makeClient("https://svc${i}.example.com/v1");`,
          `export function load${i}() { return client${i}.get("/items"); }`,
        );
      }
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "reassigned-local-branches/typescript",
    family: "reassigned-local-branches",
    language: "typescript",
    description:
      "Express route with N sequential `if` branches reassigning a local URL and status.",
    packs: ["express", "fetch"],
    baseN: 30,
    expects: (n) => ({
      routes: 1,
      clients: n === 1 ? 2 : 1,
    }),
    generate: (n) => {
      const lines = [
        'import express from "express";',
        "const app = express();",
        'app.get("/build", async (req, res) => {',
        '  let url = "https://api.example.com/base";',
        '  let status = "init";',
      ];
      for (const i of range(n)) {
        lines.push(
          `  if (req.query.f${i}) { url = "https://api.example.com/b/${i}"; status = "s${i}"; }`,
        );
      }
      lines.push(
        "  await fetch(url);",
        "  res.status(200).json({ status });",
        "});",
        "export default app;",
      );
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "rest-entry-reads/typescript",
    family: "rest-entry-reads",
    language: "typescript",
    description: "One function that reads an entry of its `...args` N times.",
    packs: ["fetch"],
    baseN: 900,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        "export function load(...args: string[]) {",
        "  const seen: string[] = [];",
        ...range(n).map((i) => `  seen.push(args[${i % 8}]);`),
        '  return fetch("https://api.example.com/items");',
        "}",
      ];
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "discriminated-union-switch/typescript",
    family: "discriminated-union-switch",
    language: "typescript",
    description:
      "Express route switching over a discriminated union of N variants with distinct response shapes.",
    packs: ["express"],
    baseN: 50,
    expects: (n) => ({ routes: 1, handlerTransitions: n }),
    generate: (n) => {
      const union = range(n)
        .map((i) => `{ kind: "e${i}"; v${i}: string }`)
        .join(" | ");
      const cases = range(n).map(
        (i) =>
          `    case "e${i}": res.status(200).json({ kind: "e${i}", val: ev.v${i} }); return;`,
      );
      const lines = [
        'import express from "express";',
        `type Event = ${union};`,
        "const app = express();",
        'app.post("/events", (req, res) => {',
        "  const ev = req.body as Event;",
        "  switch (ev.kind) {",
        ...cases,
        "  }",
        "});",
        "export default app;",
      ];
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "functions-in-a-row/typescript",
    family: "functions-in-a-row",
    language: "typescript",
    description:
      "One file with N functions where each one hands its response to the one before it.",
    packs: ["express"],
    baseN: 500,
    expects: () => ({ routes: 1 }),
    generate: (n) => {
      const lines = [
        'import express, { type Response } from "express";',
        "const app = express();",
        "function step0(res: Response) { res.status(201).json({}); }",
        ...range(n).map(
          (i) => `function step${i + 1}(res: Response) { step${i}(res); }`,
        ),
        `app.get("/orders", (req, res) => { step${n}(res); });`,
        "export default app;",
      ];
      return tsProject({ "src/main.ts": `${lines.join("\n")}\n` });
    },
  },
  {
    id: "circle-of-callers/typescript",
    family: "circle-of-callers",
    language: "typescript",
    description:
      "Twelve clients whose options go through functions that call each other in a circle, with N times as many pairs of them.",
    packs: ["fetch"],
    baseN: 50,
    expects: () => ({
      clients: CIRCLE_CLIENTS,
      clientsWithPath: CIRCLE_CLIENTS,
    }),
    generate: (n) => {
      const size = circleSize(n, 17);
      const steps = range(size).flatMap((i) => [
        `function step${i}(options: any, depth: number): any {`,
        "  if (depth === 0) {",
        "    return options;",
        "  }",
        `  return step${(i + 1) % size}(options, depth - 1);`,
        "}",
      ]);
      const clients = range(CIRCLE_CLIENTS).flatMap((i) => [
        `export function load${i}() {`,
        `  return fetch("https://api.example.com/item/${i}", step${i}({ method: "POST" }, ${i}));`,
        "}",
      ]);
      return tsProject({
        "src/main.ts": `${[...steps, ...clients].join("\n")}\n`,
      });
    },
  },
];
