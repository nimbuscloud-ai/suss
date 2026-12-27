import { CIRCLE_CLIENTS, circleSize } from "./circle.js";

import type { Pattern } from "../types.js";

function range(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index);
}

export const PYTHON_PATTERNS: readonly Pattern[] = [
  {
    id: "identity-reassign/python",
    family: "identity-reassign",
    language: "python",
    description:
      "A helper returning its argument, called from N functions as `options = with_defaults(options)`.",
    packs: ["httpx"],
    baseN: 15,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def with_defaults(options):",
        "    return options",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def call_${i}():`,
          `    options = {"url": "https://api.example.com/item/${i}"}`,
          "    options = with_defaults(options)",
          '    return httpx.get(options["url"])',
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "two-helpers-reassign/python",
    family: "two-helpers-reassign",
    language: "python",
    description:
      "Two helpers returning their argument wrapped around one value, called from N functions as `options = with_defaults(with_headers(options))`.",
    packs: ["httpx"],
    baseN: 75,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def with_headers(options):",
        "    return options",
        "",
        "def with_defaults(options):",
        "    return options",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def call_${i}():`,
          `    options = {"url": "https://api.example.com/item/${i}"}`,
          "    options = with_defaults(with_headers(options))",
          '    return httpx.get(options["url"])',
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "helper-many-callers/python",
    family: "helper-many-callers",
    language: "python",
    description:
      "One helper called from N places that each pass a different dict literal.",
    packs: ["httpx"],
    baseN: 40,
    expects: () => ({ clients: 1 }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def send_request(cfg):",
        '    return httpx.get(cfg["url"])',
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def caller_${i}():`,
          `    return send_request({"url": "https://api.example.com/r/${i}", "tag": "t${i}"})`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "common-method-name/python",
    family: "common-method-name",
    language: "python",
    description:
      "A method `get` that reads the environment, called from N routes, and N other classes whose `get` methods call each other in a chain. The last one passes a name that suss can't read.",
    packs: ["fastapi"],
    baseN: 50,
    expects: (n) => ({ routes: n, variables: n }),
    generate: (n) => {
      const lines = [
        "import os",
        "from fastapi import FastAPI",
        "from tenants import current_tenant",
        "",
        "app = FastAPI()",
        "",
        "class Settings:",
        "    def get(self, key):",
        "        return os.environ[key]",
        "",
      ];
      for (const i of range(n)) {
        // The tenant doesn't depend on `row`, so nobody further up the chain can say more about it.
        lines.push(
          `class Store${i}:`,
          "    def get(self, row):",
          '        if row.get("closed") or row.get("hidden"):',
          "            return None",
          i === 0
            ? "        Settings().get(current_tenant())"
            : `        Store${i - 1}().get(row)`,
          "",
          `@app.get("/r/${i}")`,
          `def route_${i}(row):`,
          `    Store${i}().get(row)`,
          `    return Settings().get("KEY_${i}")`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "return-chain/python",
    family: "return-chain",
    language: "python",
    description: "A chain of N functions that return one another's calls.",
    packs: ["httpx"],
    baseN: 25,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def step_0():",
        '    return httpx.Client(base_url="https://api.example.com/v1")',
        "",
      ];
      for (let i = 1; i < n; i++) {
        lines.push(`def step_${i}():`, `    return step_${i - 1}()`, "");
      }
      lines.push(
        `client = step_${n - 1}()`,
        "",
        "def load():",
        '    return client.get("/items")',
      );
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "routes-on-router/python",
    family: "routes-on-router",
    language: "python",
    description: "N FastAPI routes registered on one app.",
    packs: ["fastapi"],
    baseN: 50,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = ["from fastapi import FastAPI", "", "app = FastAPI()", ""];
      for (const i of range(n)) {
        lines.push(
          `@app.get("/r/${i}")`,
          `def route_${i}():`,
          `    return {"id": ${i}}`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "same-method-name/python",
    family: "same-method-name",
    language: "python",
    description:
      "One FastAPI app passed to `register` of 9N objects, where N of them register a route on it.",
    packs: ["fastapi"],
    baseN: 60,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = ["from fastapi import FastAPI", "", "app = FastAPI()", ""];
      for (const i of range(n)) {
        lines.push(
          `class Plugin${i}:`,
          "    def register(self, target):",
          `        @target.get("/r/${i}")`,
          `        def route_${i}():`,
          `            return {"id": ${i}}`,
          "",
          `plugin_${i} = Plugin${i}()`,
          `plugin_${i}.register(app)`,
          "",
        );
      }
      for (const i of range(8 * n)) {
        lines.push(
          `class Idle${i}:`,
          "    def register(self, target):",
          "        pass",
          "",
          `idle_${i} = Idle${i}()`,
          `idle_${i}.register(app)`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "mounted-routers/python",
    family: "mounted-routers",
    language: "python",
    description: "N FastAPI APIRouters included on one app.",
    packs: ["fastapi"],
    baseN: 30,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const lines = [
        "from fastapi import APIRouter, FastAPI",
        "",
        "app = FastAPI()",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `router_${i} = APIRouter()`,
          `@router_${i}.get("/item")`,
          `def item_${i}():`,
          `    return {"part": ${i}}`,
          `app.include_router(router_${i}, prefix="/m${i}")`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "middleware-stack/python",
    family: "middleware-stack",
    language: "python",
    description: "N FastAPI dependencies registered globally ahead of routes.",
    packs: ["fastapi"],
    baseN: 30,
    expects: (n) => ({ routes: 4, middleware: n }),
    generate: (n) => {
      const lines = ["from fastapi import Depends, FastAPI, HTTPException", ""];
      const deps: string[] = [];
      for (const i of range(n)) {
        lines.push(
          `def guard_${i}(flag: bool = True):`,
          "    if not flag:",
          "        raise HTTPException(status_code=401)",
          "",
        );
        deps.push(`Depends(guard_${i})`);
      }
      lines.push(`app = FastAPI(dependencies=[${deps.join(", ")}])`, "");
      for (const j of range(4)) {
        lines.push(
          `@app.get("/route/${j}")`,
          `def route_${j}():`,
          `    return {"ok": ${j}}`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "shared-object/python",
    family: "shared-object",
    language: "python",
    description:
      "One shared dict written to in N functions and read in N functions.",
    packs: ["httpx"],
    baseN: 30,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        'state = {"url": "https://api.example.com/init", "tag": "init"}',
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def write_${i}():`,
          `    state["url"] = "https://api.example.com/w/${i}"`,
          "",
        );
      }
      for (const i of range(n)) {
        lines.push(
          `def read_${i}():`,
          '    return httpx.get(state["url"])',
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "base-class-overrides/python",
    family: "base-class-overrides",
    language: "python",
    description:
      "N classes extending one base class whose method calls an overridden method.",
    packs: ["httpx"],
    baseN: 40,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "class BaseClient:",
        "    def endpoint(self):",
        '        return "https://api.example.com/base"',
        "    def run(self):",
        "        return httpx.get(self.endpoint())",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `class Client${i}(BaseClient):`,
          "    def endpoint(self):",
          `        return "https://api.example.com/s/${i}"`,
          "",
          `def run_${i}():`,
          `    return Client${i}().run()`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "barrel-imports/python",
    family: "barrel-imports",
    language: "python",
    description: "N files importing helpers through one `__init__.py` barrel.",
    packs: ["httpx"],
    baseN: 20,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const files: Record<string, string> = {};
      const initLines: string[] = [];
      for (const i of range(n)) {
        files[`helpers/h${i}.py`] = [
          `def url_${i}():`,
          `    return "https://api.example.com/h/${i}"`,
          "",
        ].join("\n");
        initLines.push(`from .h${i} import url_${i}`);
        files[`consumers/c${i}.py`] = [
          "import httpx",
          `from helpers import url_${i}`,
          "",
          `def load_${i}():`,
          `    return httpx.get(url_${i}())`,
          "",
        ].join("\n");
      }
      files["helpers/__init__.py"] = `${initLines.join("\n")}\n`;
      files["consumers/__init__.py"] = "";
      return files;
    },
  },
  {
    id: "dispatch-table/python",
    family: "dispatch-table",
    language: "python",
    description:
      "A dict of N functions called through a computed key from a route.",
    packs: ["fastapi", "httpx"],
    baseN: 40,
    expects: (n) => ({ routes: 1, clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
      ];
      const entries: string[] = [];
      for (const i of range(n)) {
        lines.push(
          `def fn_${i}():`,
          `    return httpx.get("https://api.example.com/table/${i}")`,
          "",
        );
        entries.push(`    "k${i}": fn_${i},`);
      }
      lines.push(
        "HANDLERS = {",
        ...entries,
        "}",
        "",
        '@app.get("/dispatch/{kind}")',
        "def dispatch(kind: str):",
        "    fn = HANDLERS.get(kind)",
        "    if fn:",
        "        fn()",
        '    return {"ok": True}',
      );
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "rest-entry-reads/python",
    family: "rest-entry-reads",
    language: "python",
    description:
      "One function that reads an entry of its `*args` and one of its `**options` N times each.",
    packs: ["httpx"],
    baseN: 900,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def load(*args, **options):",
        "    seen = []",
        ...range(n).flatMap((i) => [
          `    seen.append(args[${i % 8}])`,
          `    seen.append(options["key${i % 8}"])`,
        ]),
        '    return httpx.get("https://api.example.com/items")',
      ];
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "client-factory/python",
    family: "client-factory",
    language: "python",
    description: "N httpx clients built by one factory function.",
    packs: ["httpx"],
    baseN: 30,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        "import httpx",
        "",
        "def make_client(base_url):",
        "    return httpx.Client(base_url=base_url)",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `client_${i} = make_client("https://svc${i}.example.com/v1")`,
          `def load_${i}():`,
          `    return client_${i}.get("/items")`,
          "",
        );
      }
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "circle-of-callers/python",
    family: "circle-of-callers",
    language: "python",
    description:
      "Twelve clients whose options go through functions that call each other in a circle, with N times as many pairs of them.",
    packs: ["httpx"],
    baseN: 50,
    expects: () => ({ clients: CIRCLE_CLIENTS }),
    generate: (n) => {
      const size = circleSize(n, 22);
      const steps = range(size).flatMap((i) => [
        `def step_${i}(options, depth):`,
        "    if depth == 0:",
        "        return options",
        `    return step_${(i + 1) % size}(options, depth - 1)`,
        "",
      ]);
      const clients = range(CIRCLE_CLIENTS).flatMap((i) => [
        `def load_${i}():`,
        `    options = step_${i}({"url": "https://api.example.com/items"}, ${i})`,
        '    return httpx.get(options["url"])',
        "",
      ]);
      const lines = ["import httpx", "", ...steps, ...clients];
      return { "main.py": `${lines.join("\n")}\n` };
    },
  },
];
