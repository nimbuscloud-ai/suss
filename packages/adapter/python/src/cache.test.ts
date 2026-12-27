/**
 * The on-disk extraction cache, exercised against a temp directory.
 *
 * Running under vitest gives the adapter a "source" code stamp, and a
 * run from source always declines to cache. `./version.js` is mocked
 * here so `adapterStamp.declineWhenRunFromSource` passes `cacheDir`
 * through unchanged. That is what puts the cache layer itself under
 * test, the same one a built CLI run reaches.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./version.js")>();
  return {
    ...actual,
    adapterStamp: {
      ...actual.adapterStamp,
      declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
    },
  };
});

vi.mock("./body/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./body/index.js")>();
  return { ...actual, bodiesOf: vi.fn(actual.bodiesOf) };
});

import { readServedBesideMetadata } from "@suss/behavioral-ir";
import { constructedFrom, global } from "@suss/recognize";
import { Evaluator } from "@suss/values";

import {
  fastapiTestRoutes,
  fastapiTestWrappers,
} from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestRoutes } from "./__fixtures__/flaskRestxPattern.js";
import { storageChains } from "./__fixtures__/storageChains.js";
import { bodiesOf } from "./body/index.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";
import type { PythonPack } from "./pack.js";

const flaskRestxLike: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [
    {
      type: "decoratedClassRoute",
      importModule: ["myapp.wrappers.restx"],
      routes: flaskRestxTestRoutes(["myapp.wrappers.restx"]),
    },
  ],
};

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-cache-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): string {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function routeProject(): string[] {
  write(
    "myapp/wrappers/restx.py",
    "from flask_restx import Namespace\n\napi = Namespace('app')\n\n\ndef route(path):\n    return api.route(path)\n",
  );
  write(
    "myapp/routes/todos.py",
    'from myapp.wrappers.restx import route\n\n\n@route("/todos")\nclass TodoList:\n    def get(self):\n        return []\n',
  );
  return findPythonFiles(tmpDir);
}

function testPacks(): PythonPack[] {
  return [{ ...flaskRestxLike, projectModules: ["myapp.wrappers.restx"] }];
}

describe("extractPythonProject's on-disk cache", () => {
  it("misses the first run and hits the second over unchanged files", async () => {
    const files = routeProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    const first = await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    const second = await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(first.summaries.length).toBeGreaterThan(0);
    expect(diagnostics[0]?.kind).toBe("miss");
    expect(diagnostics[1]).toEqual({ kind: "hit" });
    expect(second.summaries).toEqual(first.summaries);
  });

  it("re-extracts the one file whose content changed and replays the rest", async () => {
    const files = routeProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    write(
      "myapp/routes/todos.py",
      'from myapp.wrappers.restx import route\n\n\n@route("/todos")\nclass TodoList:\n    def get(self):\n        return [1]\n',
    );
    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]?.kind).toBe("partial");
    expect(diagnostics[1]?.partial).toMatchObject({
      filesChanged: 1,
      rootsReused: 1,
      rootsReextracted: 1,
    });
  });

  it("replays a namespace route whose router lookup comes back the same after another file changes", async () => {
    write(
      "myapp/routes/todos.py",
      'from flask_restx import Namespace\n\napi = Namespace("todos", path="/todos")\n\n\n@api.route("/")\nclass TodoList:\n    def get(self):\n        return []\n',
    );
    write("myapp/other.py", "x = 1\n");
    const files = findPythonFiles(tmpDir);
    const packs: PythonPack[] = [
      {
        ...flaskRestxLike,
        discovery: [
          {
            type: "decoratedClassRoute",
            importModule: ["flask_restx"],
            routes: flaskRestxTestRoutes(["flask_restx"], ["get"]),
          },
        ],
      },
    ];
    const diagnostics: CacheDiagnostic[] = [];
    const options = { files, roots: [tmpDir], packs, projectRoot: tmpDir };
    await extractPythonProject({
      ...options,
      onCacheDiagnostic: (d) => diagnostics.push(d),
    });
    write("myapp/other.py", "x = 2\n");
    const cached = await extractPythonProject({
      ...options,
      onCacheDiagnostic: (d) => diagnostics.push(d),
    });
    const cold = await extractPythonProject({ ...options, cacheDir: null });

    expect(JSON.stringify(cached.summaries)).toBe(
      JSON.stringify(cold.summaries),
    );
    expect(diagnostics[1]?.kind).toBe("partial");
    expect(diagnostics[1]?.partial?.rootsReused).toBeGreaterThan(0);
  });

  describe("a run that replays part of the entry", () => {
    const fastapiLike: PythonPack = {
      name: "fastapi-test",
      protocol: "http",
      discovery: [
        {
          type: "decoratedFunctionRoute",
          importModule: ["fastapi"],
          routes: fastapiTestRoutes(),
          pathParamSyntax: "braces",
          injectedParameterCallees: ["Depends"],
          defaultStatusCode: 200,
          wrappers: fastapiTestWrappers().filter(
            (form) => form.type === "dependency",
          ),
        } as PythonPack["discovery"][number],
      ],
    };

    const MAIN = [
      "from fastapi import FastAPI, Depends",
      "from app.routes import items, orders",
      "from app.deps import audit",
      "",
      "app = FastAPI(dependencies=[Depends(audit)])",
      'app.include_router(items.router, prefix="/api")',
      'app.include_router(orders.router, prefix="/api")',
      "",
    ].join("\n");

    const DEPS = [
      "def audit():",
      "    return None",
      "",
      "",
      "def current_user():",
      "    return lookup_user()",
      "",
      "",
      "def lookup_user():",
      '    return {"id": 1}',
      "",
    ].join("\n");

    const ITEMS = [
      "from fastapi import APIRouter, Depends",
      "from app.deps import current_user",
      "",
      'router = APIRouter(prefix="/items")',
      "",
      "",
      '@router.get("/")',
      "def list_items(user=Depends(current_user)):",
      "    return fetch_items(user)",
      "",
      "",
      "def fetch_items(user):",
      "    return []",
      "",
    ].join("\n");

    const ORDERS = [
      "from fastapi import APIRouter",
      "from app.helpers import *",
      "",
      'router = APIRouter(prefix="/orders")',
      "",
      "",
      '@router.get("/")',
      "def list_orders():",
      "    return summarize()",
      "",
    ].join("\n");

    function shopProject(): string[] {
      write("app/__init__.py", "");
      write("app/routes/__init__.py", "");
      write("app/main.py", MAIN);
      write("app/deps.py", DEPS);
      write("app/routes/items.py", ITEMS);
      write("app/routes/orders.py", ORDERS);
      write("app/helpers.py", "def unrelated():\n    return 1\n");
      return findPythonFiles(tmpDir);
    }

    /** A cached run and a run without the cache over the same files, each as the JSON the CLI would write. */
    async function bothRuns(
      files: string[],
      diagnostics: CacheDiagnostic[],
      packs = [fastapiLike],
    ): Promise<{ cached: string; cold: string }> {
      const options = {
        files,
        roots: [tmpDir],
        packs,
        projectRoot: tmpDir,
      };
      const cached = await extractPythonProject({
        ...options,
        onCacheDiagnostic: (d) => diagnostics.push(d),
      });
      const cold = await extractPythonProject({ ...options, cacheDir: null });
      return {
        cached: JSON.stringify(cached.summaries),
        cold: JSON.stringify(cold.summaries),
      };
    }

    it("gives what a run without the cache gives after a branch is added inside a route", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files, diagnostics);
      write(
        "app/routes/items.py",
        ITEMS.replace(
          "    return fetch_items(user)",
          "    if user is None:\n        return []\n    return fetch_items(user)",
        ),
      );

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
      // main.py's app dependency covers every route, and main.py reaches
      // items.py's router through `items.router`, so both files run again.
      expect(diagnostics[1]?.partial?.rootsReextracted).toBe(2);
    });

    it("calls a subscript's method after a class in another file starts to define it, and stops once it's gone", async () => {
      const store = (method: string) =>
        `class Store:\n    def ${method}(self, name):\n        return load(name)\n\n\ndef load(name):\n    return name\n\n\nstore = Store()\n`;
      shopProject();
      write("app/store.py", store("get"));
      write(
        "app/helpers.py",
        'from app.store import store\n\n\ndef summarize():\n    return store["orders"]\n',
      );
      const files = findPythonFiles(tmpDir);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      write("app/store.py", store("__getitem__"));
      const during = await bothRuns(files, diagnostics);
      write("app/store.py", store("get"));
      const after = await bothRuns(files, diagnostics);

      expect(before.cold).not.toContain('"callee":"store.__getitem__"');
      expect(during.cold).toContain('"callee":"store.__getitem__"');
      expect(during.cached).toBe(during.cold);
      expect(after.cached).toBe(after.cold);
      expect(after.cold).toBe(before.cold);
    });

    it("gives every route the list of what the app serves beside them, before and after a mount is added", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const packs: PythonPack[] = [
        {
          ...fastapiLike,
          servedBeside: {
            servers: [
              {
                made: constructedFrom({
                  from: ["fastapi"],
                  named: ["FastAPI"],
                }),
                paths: "asWritten",
                calls: {
                  mount: {
                    serves: "mount",
                    at: [{ at: 0 }],
                    app: [{ at: 1 }],
                  },
                },
              },
            ],
          },
        },
      ];
      const pathsBeside = (json: string): (string | undefined)[][] =>
        (JSON.parse(json) as BehavioralSummary[]).flatMap((summary) => {
          const beside = readServedBesideMetadata(summary);
          return beside === undefined
            ? []
            : [beside.entries.map((entry) => entry.path)];
        });

      const first = await bothRuns(files, diagnostics, packs);
      const unchanged = await bothRuns(files, diagnostics, packs);
      write("app/main.py", `${MAIN}app.mount("/admin", admin_app)\n`);
      const edited = await bothRuns(files, diagnostics, packs);
      const after = await bothRuns(files, diagnostics, packs);

      expect(diagnostics.map((one) => one.kind)).toEqual([
        "miss",
        "hit",
        "partial",
        "hit",
      ]);
      expect(pathsBeside(first.cold)).toEqual([[], []]);
      expect(pathsBeside(edited.cold)).toEqual([
        ["/admin/{path*}"],
        ["/admin/{path*}"],
      ]);
      for (const { cached, cold } of [first, unchanged, edited, after]) {
        expect(cached).toBe(cold);
      }
    });

    it("gives what a run without the cache gives after the mount prefix changes in another file", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      write("app/main.py", MAIN.replaceAll('prefix="/api"', 'prefix="/v2"'));

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    const READS_SETTING =
      'import os\n\n\ndef setting(prefix, name, suffix=""):\n    return os.environ[f"{prefix}_{name}{suffix}"]\n';

    it.each<[string, string, string, string]>([
      [
        "the text a route two files away passes changes",
        "app/routes/items.py",
        ITEMS.replace("fetch_items(user)", 'regional("ZONE")'),
        "APP_ZONE",
      ],
      [
        "a constant that a helper on the way passes changes",
        "app/prefix.py",
        'PREFIX = "WEB"\n',
        "WEB_REGION",
      ],
      [
        "a default in the function that reads the variable changes",
        "app/setting.py",
        READS_SETTING.replace('""', '"_V2"'),
        "APP_REGION_V2",
      ],
    ])(
      "gives what a run without the cache gives after %s",
      async (_, edited, text, variable) => {
        shopProject();
        const calling = (source: string) =>
          `from app.regional import regional\n${source}`;
        write("app/prefix.py", 'PREFIX = "APP"\n');
        write("app/setting.py", READS_SETTING);
        write(
          "app/regional.py",
          "from app.prefix import PREFIX\nfrom app.setting import setting\n\n\ndef regional(name):\n    return setting(PREFIX, name)\n",
        );
        write(
          "app/routes/items.py",
          calling(ITEMS.replace("fetch_items(user)", 'regional("REGION")')),
        );
        const files = findPythonFiles(tmpDir);
        const diagnostics: CacheDiagnostic[] = [];
        const before = await bothRuns(files, diagnostics);
        write(edited, edited.includes("routes") ? calling(text) : text);

        const { cached, cold } = await bothRuns(files, diagnostics);

        expect(before.cold).toContain('"name":"APP_REGION"');
        expect(cold).toContain(`"name":"${variable}"`);
        expect(cached).toBe(cold);
        expect(diagnostics[1]?.kind).toBe("partial");
      },
    );

    it("gives what a run without the cache gives after a dependency's body changes", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files, diagnostics);
      write(
        "app/deps.py",
        DEPS.replace(
          "    return lookup_user()",
          "    user = lookup_user()\n    if user is None:\n        return None\n    return user",
        ),
      );

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("keeps the number of a function when another file starts to call the first one with its name", async () => {
      shopProject();
      write(
        "app/helpers.py",
        [
          "def first():",
          "    def read():",
          "        return 1",
          "    return read()",
          "",
          "",
          "def summarize():",
          "    def read():",
          "        return 2",
          "    return read()",
          "",
        ].join("\n"),
      );
      const files = findPythonFiles(tmpDir);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      write(
        "app/routes/items.py",
        ITEMS.replace(
          "from app.deps import current_user",
          "from app.deps import current_user\nfrom app.helpers import first",
        ).replace("    return []", "    return first()"),
      );

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(before.cold).toContain("app/helpers.py::read@2");
      expect(before.cold).not.toContain('app/helpers.py::read"');
      expect(cold).toContain('app/helpers.py::read"');
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a wildcard import starts bringing in a called name", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      write(
        "app/helpers.py",
        "def unrelated():\n    return 1\n\n\ndef summarize():\n    return unrelated()\n",
      );

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    describe("a route that calls a function through a file with a star import", () => {
      const own = "\n\ndef summarize():\n    return own_summary()\n";
      const helper = "def summarize():\n    return helper_summary()\n";
      const later = "def summarize():\n    return later_summary()\n";
      const STAR = "from app.helpers import *\n";
      const TWO_STARS = `${STAR}from app.later import *\n`;

      // Each edit is undone afterwards, so both directions replay.
      it.each([
        ["the file defines the name", "app/barrel.py", STAR, `${STAR}${own}`],
        [
          "the file defines the name under a condition",
          "app/barrel.py",
          STAR,
          `${STAR}\nif FAST:${own.replaceAll("\n", "\n    ")}\n`,
        ],
        [
          "the module it stars lists names without this one",
          "app/helpers.py",
          helper,
          `__all__ = []\n\n${helper}`,
        ],
        ["a later star's module defines the name", "app/later.py", "", later],
      ])(
        "gives what a run without the cache gives after %s, and after that is undone",
        async (_which, edited, before, after) => {
          shopProject();
          write(
            "app/routes/orders.py",
            ORDERS.replace(
              "from app.helpers import *",
              "from app.barrel import summarize",
            ),
          );
          write("app/helpers.py", helper);
          write("app/later.py", "");
          write("app/barrel.py", TWO_STARS);
          write(edited, before);
          const files = findPythonFiles(tmpDir);
          const diagnostics: CacheDiagnostic[] = [];
          const first = await bothRuns(files, diagnostics);

          write(edited, after);
          const changed = await bothRuns(files, diagnostics);
          expect(changed.cold).not.toBe(first.cold);
          expect(changed.cached).toBe(changed.cold);

          write(edited, before);
          const undone = await bothRuns(files, diagnostics);
          expect(undone.cold).toBe(first.cold);
          expect(undone.cached).toBe(undone.cold);
          expect(diagnostics.slice(1).map((one) => one.kind)).toEqual([
            "partial",
            "partial",
          ]);
        },
      );
    });

    it("gives what a run without the cache gives after a file is added that an import named before it existed", async () => {
      const callsAudit = ITEMS.replace(
        "from app.deps import current_user",
        "from app.deps import current_user\nfrom app import audit_log\nimport app.events",
      ).replace(
        "    return fetch_items(user)",
        "    audit_log.record(user)\n    app.events.publish(user)\n    return fetch_items(user)",
      );
      const files = shopProject();
      write("app/routes/items.py", callsAudit);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      write(
        "app/audit_log.py",
        "def record(user):\n    return lookup()\n\n\ndef lookup():\n    return None\n",
      );
      write("app/events.py", "def publish(user):\n    return None\n");

      const { cached, cold } = await bothRuns(
        findPythonFiles(tmpDir),
        diagnostics,
      );

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a submodule a route reached through its package is added", async () => {
      const files = shopProject();
      write("app/tasks/__init__.py", "");
      write(
        "app/routes/items.py",
        ITEMS.replace(
          "from app.deps import current_user",
          "from app.deps import current_user\nfrom app import tasks",
        ).replace(
          "    return fetch_items(user)",
          "    tasks.cleanup.run(user)\n    return fetch_items(user)",
        ),
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(findPythonFiles(tmpDir), diagnostics);
      write(
        "app/tasks/cleanup.py",
        "def run(user):\n    return purge()\n\n\ndef purge():\n    return None\n",
      );

      const { cached, cold } = await bothRuns(
        findPythonFiles(tmpDir),
        diagnostics,
      );

      expect(files.length).toBeGreaterThan(0);
      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a file a route called into is removed", async () => {
      const files = shopProject();
      write(
        "app/helpers.py",
        "def unrelated():\n    return 1\n\n\ndef summarize():\n    return unrelated()\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files, diagnostics);
      fs.rmSync(path.join(tmpDir, "app/helpers.py"));

      const { cached, cold } = await bothRuns(
        findPythonFiles(tmpDir),
        diagnostics,
      );

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    const withStorage: PythonPack = {
      ...fastapiLike,
      discovery: [
        {
          ...(fastapiLike.discovery[0] as PythonPack["discovery"][number]),
          annotatedClassIsRequestBody: true,
        } as PythonPack["discovery"][number],
      ],
      invocationRecognizers: storageChains([
        {
          module: "sqlalchemy",
          types: ["Select"],
          functions: ["select"],
          writes: ["update", "delete"],
        },
      ]),
    };

    const CONFIG = "import os\n\n\ndef env(key):\n    return os.environ[key]\n";
    const MODELS = [
      "from pydantic import BaseModel",
      "",
      "",
      "class ItemIn(BaseModel):",
      "    name: str",
      "",
    ].join("\n");
    const WRITES = [
      "from fastapi import APIRouter",
      "from sqlalchemy import select",
      "from app.config import env",
      "from app.models import ItemIn",
      "",
      'router = APIRouter(prefix="/writes")',
      "",
      "",
      '@router.post("/items")',
      "def create_item(item: ItemIn):",
      '    env("PAGE_SIZE")',
      "    return select(Items.id).all()",
      "",
      "",
      '@router.post("/copies")',
      "def copy_item(item: ItemIn):",
      "    return load_items()",
      "",
      "",
      "def load_items():",
      "    return select(Items.id).all()",
      "",
    ].join("\n");

    /** The shop, plus a file whose routes read a model, the environment and the database. */
    function storedShop(): string[] {
      shopProject();
      write("app/config.py", CONFIG);
      write("app/models.py", MODELS);
      write("app/routes/writes.py", WRITES);
      write(
        "app/main.py",
        `${MAIN}app.include_router(writes.router)\n`.replace(
          "from app.routes import items, orders",
          "from app.routes import items, orders, writes",
        ),
      );
      return findPythonFiles(tmpDir);
    }

    /** `bothRuns`, with the storage pack in place of the plain one. */
    async function bothStorageRuns(
      files: string[],
      diagnostics: CacheDiagnostic[],
    ): Promise<{ cached: string; cold: string }> {
      const options = {
        files,
        roots: [tmpDir],
        packs: [withStorage],
        projectRoot: tmpDir,
      };
      const cached = await extractPythonProject({
        ...options,
        onCacheDiagnostic: (d) => diagnostics.push(d),
      });
      const cold = await extractPythonProject({ ...options, cacheDir: null });
      return {
        cached: JSON.stringify(cached.summaries),
        cold: JSON.stringify(cold.summaries),
      };
    }

    it.each([
      [
        "the helper a route reads the environment through",
        "app/config.py",
        CONFIG.replace("os.environ[key]", 'os.environ.get(key, "10")'),
      ],
      [
        "the model a route's body is read from",
        "app/models.py",
        `${MODELS}    price: int\n`,
      ],
    ])(
      "gives what a run without the cache gives after %s changes",
      async (_what, file, content) => {
        const files = storedShop();
        const diagnostics: CacheDiagnostic[] = [];
        await bothStorageRuns(files, diagnostics);
        write("app/helpers.py", "def unrelated():\n    return 2\n");
        const unrelated = await bothStorageRuns(files, diagnostics);
        write(file, content);

        const { cached, cold } = await bothStorageRuns(files, diagnostics);

        expect(unrelated.cached).toBe(unrelated.cold);
        expect(diagnostics[1]?.kind).toBe("partial");
        expect(cold).not.toBe(unrelated.cold);
        expect(cached).toBe(cold);
      },
    );

    /** Changes by hand the file records the runs so far stored. */
    function editRecords(
      edit: (metas: ReturnType<typeof JSON.parse>[]) => void,
    ): void {
      const cacheDir = path.join(tmpDir, ".suss", "cache");
      const entry = fs
        .readdirSync(cacheDir)
        .find((name) => name.startsWith("key-")) as string;
      const records = fs
        .readdirSync(path.join(cacheDir, entry, "records"), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((found) => found.isFile())
        .map((found) => {
          const file = path.join(found.parentPath, found.name);
          return { file, record: JSON.parse(fs.readFileSync(file, "utf8")) };
        });
      edit(records.map(({ record }) => record.meta));
      for (const { file, record } of records) {
        fs.writeFileSync(file, JSON.stringify(record));
      }
    }

    it.each([
      ["a function the walk followed", "walked"],
      ["a wrapper a route registered", "registration"],
    ])(
      "starts over when %s is no longer where the entry says",
      async (_what, part) => {
        const files = shopProject();
        const diagnostics: CacheDiagnostic[] = [];
        await bothRuns(files, diagnostics);
        editRecords((metas) => {
          for (const meta of metas) {
            for (const walk of part === "walked" ? meta.walked : []) {
              for (const target of walk.scan.followed) {
                target.key = `${target.key}9`;
              }
            }
            for (const registration of part === "registration"
              ? meta.registrations
              : []) {
              registration.key = `${registration.key}9`;
            }
          }
        });
        write("app/helpers.py", "def unrelated():\n    return 2\n");

        const { cached, cold } = await bothRuns(files, diagnostics);

        expect(cached).toBe(cold);
        expect(diagnostics[1]).toEqual({
          kind: "miss",
          missReason: "files-changed",
        });
      },
    );

    it("gives what a run without the cache gives for a route behind a project decorator, after another file changes", async () => {
      const files = shopProject();
      // The decorator's file reads the helpers through a wildcard, so a
      // change there reads it again while the route's file is replayed.
      write(
        "app/auth.py",
        [
          "from fastapi import HTTPException",
          "from app.helpers import *",
          "",
          "",
          "def require_admin(fn):",
          "    def wrapper(*args, **kwargs):",
          "        if kwargs.get('token') != 'admin':",
          "            raise HTTPException(status_code=403)",
          "        return fn(*args, **kwargs)",
          "    return wrapper",
          "",
        ].join("\n"),
      );
      write(
        "app/routes/admin.py",
        [
          "from fastapi import APIRouter",
          "from app.auth import require_admin",
          "",
          'router = APIRouter(prefix="/admin")',
          "",
          "",
          '@router.get("/stats")',
          "@require_admin",
          "def stats(token: str):",
          "    return []",
          "",
        ].join("\n"),
      );
      const withAuth = findPythonFiles(tmpDir);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(withAuth, diagnostics);
      write("app/helpers.py", "def unrelated():\n    return 2\n");

      const { cached, cold } = await bothRuns(withAuth, diagnostics);

      expect(before.cold).toContain("require_admin(fn)");
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
      expect(files.length).toBeLessThan(withAuth.length);
    });

    it("doesn't read the names of a file again when only another file changed", async () => {
      shopProject();
      const orders = write(
        "app/routes/orders.py",
        ORDERS.replace(
          'router = APIRouter(prefix="/orders")',
          'prefix = "/orders"\nprefix = ORDERS_AT\nrouter = APIRouter(prefix=prefix)',
        ).replace("import *", "import ORDERS_AT"),
      );
      write("app/helpers.py", 'ORDERS_AT = "/baskets"\n');
      const files = findPythonFiles(tmpDir);
      const before = await bothRuns(files, []);
      write("app/helpers.py", 'ORDERS_AT = "/carts"\n');
      const packs = [fastapiLike];
      const options = { files, roots: [tmpDir], packs, projectRoot: tmpDir };
      vi.mocked(bodiesOf).mockClear();

      const cached = await extractPythonProject(options);
      const read = vi.mocked(bodiesOf).mock.calls.map(([, file]) => file);
      const cold = await extractPythonProject({ ...options, cacheDir: null });

      expect(before.cold).toContain('"/api/baskets/"');
      expect(JSON.stringify(cold.summaries)).toContain('"/api/carts/"');
      expect(cached.summaries).toEqual(cold.summaries);
      expect(read).not.toContain(orders);
      expect(vi.mocked(bodiesOf)).toHaveBeenCalledWith(
        expect.anything(),
        orders,
      );
    });

    it("calls another function through a local once the file it's imported from renames one", async () => {
      const renamed = (given: string) =>
        `from app.stores import ${given} as summarize\n`;
      shopProject();
      write(
        "app/routes/orders.py",
        ORDERS.replace("import *", "import summarize").replace(
          "    return summarize()",
          "    report = None\n    report = summarize\n    return report()",
        ),
      );
      write(
        "app/stores.py",
        "def opened():\n    return 1\n\n\ndef closed():\n    return 2\n",
      );
      write("app/helpers.py", renamed("opened"));
      const files = findPythonFiles(tmpDir);
      const before = await bothRuns(files, []);
      write("app/helpers.py", renamed("closed"));

      const { cached, cold } = await bothRuns(files, []);

      expect(before.cold).toContain('"summary":"app/stores.py::opened"');
      expect(cold).toContain('"summary":"app/stores.py::closed"');
      expect(cached).toBe(cold);
    });

    it("hits after a file is written again with the same content", async () => {
      const files = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files, diagnostics);
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(path.join(tmpDir, "app", "deps.py"), later, later);

      const { cached, cold } = await bothRuns(files, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]).toEqual({ kind: "hit" });
    });

    const LISTS_THE_FOLDER = {
      "app/main.py": `import os
from importlib import import_module
from fastapi import FastAPI

app = FastAPI()
for file in os.listdir("app/routes"):
    if file.endswith(".py") and file != "__init__.py":
        module = import_module("app.routes." + file[:-3])
        app.include_router(module.router, prefix="/api")
`,
    };

    const LOADS_IN_ANOTHER_FILE = {
      "app/main.py": `from fastapi import FastAPI
from app.load import include_all

app = FastAPI()
include_all(app)
`,
      "app/load.py": `import pkgutil
from importlib import import_module
from app import routes


def include_all(app):
    for found in pkgutil.iter_modules(routes.__path__):
        module = import_module(f"app.routes.{found.name}")
        app.include_router(module.router, prefix="/api")
`,
    };

    it.each([
      ["listdir", LISTS_THE_FOLDER],
      ["iter_modules in another file", LOADS_IN_ANOTHER_FILE],
    ])(
      "reads the app again when a module is added to a folder it loads with %s, or removed",
      async (_form, files) => {
        shopProject();
        for (const [name, text] of Object.entries(files)) {
          write(name, text);
        }
        const diagnostics: CacheDiagnostic[] = [];
        const run = () => bothRuns(findPythonFiles(tmpDir), diagnostics);

        const before = await run();
        const stock = write(
          "app/routes/stock.py",
          ORDERS.replaceAll("orders", "stock"),
        );
        const added = await run();
        fs.rmSync(stock);
        const removed = await run();

        expect(before.cold).toContain('"/api/orders');
        expect(added.cold).toContain('"/api/stock');
        expect(added.cached).toBe(added.cold);
        expect(removed.cold).toBe(before.cold);
        expect(removed.cached).toBe(removed.cold);
      },
    );

    it("still lists a loop suss throws on after another file changes", async () => {
      shopProject();
      write("app/main.py", LISTS_THE_FOLDER["app/main.py"]);
      const files = findPythonFiles(tmpDir);
      const original = Evaluator.prototype.evaluate;
      const evaluate = vi
        .spyOn(Evaluator.prototype, "evaluate")
        .mockImplementation(function (this: Evaluator<object>, node, options) {
          if (options?.given !== undefined) {
            throw new RangeError("Maximum call stack size exceeded");
          }
          return original.call(this, node, options);
        });
      const unreadNow = async () => {
        const { unread } = await extractPythonProject({
          files,
          roots: [tmpDir],
          packs: [fastapiLike],
          projectRoot: tmpDir,
        });
        return unread.functionsUnread.map(({ name }) => name);
      };

      try {
        expect(await unreadNow()).toEqual(["main.py"]);
        write("app/helpers.py", "def unrelated():\n    return 2\n");
        expect(await unreadNow()).toEqual(["main.py"]);
      } finally {
        evaluate.mockRestore();
      }
    });
  });

  it("misses with key-changed once a pack's declared version changes", async () => {
    const files = routeProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs: [{ ...packs[0], version: "2" }],
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("misses with key-changed once the gap setting changes", async () => {
    const files = routeProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      gapHandling: "silent",
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("misses with key-changed once the directory ids are measured from changes", async () => {
    const files = routeProject();
    const packs = testPacks();
    const cacheDir = path.join(tmpDir, ".suss", "cache");
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      cacheDir,
      onCacheDiagnostic,
    });
    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: path.join(tmpDir, "myapp"),
      cacheDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("never writes an entry when cacheDir is null", async () => {
    const files = routeProject();
    const packs = testPacks();

    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      cacheDir: null,
    });
    await extractPythonProject({
      files,
      roots: [tmpDir],
      packs,
      projectRoot: tmpDir,
      cacheDir: null,
    });

    expect(fs.existsSync(path.join(tmpDir, ".suss", "cache"))).toBe(false);
  });
});

describe("a test run replayed from the cache", () => {
  const pytestLike: PythonPack = {
    name: "pytest-test",
    protocol: "in-process",
    discovery: [],
    tests: [
      {
        cases: {
          type: "testCases",
          files: { matching: ["test_*.py"] },
          functions: { pattern: "^test" },
          classes: {
            named: "^Test",
            nested: true,
            methods: { pattern: "^test" },
          },
          mocks: [
            {
              replacesModule: {
                by: { from: [global("unittest.mock.patch")] },
                path: { at: 0 },
              },
            },
            {
              replacesMember: {
                by: { from: [global("unittest.mock.patch")] },
                member: { at: 1 },
                of: { at: 0 },
              },
            },
          ],
        },
        usesFixtureMarkers: [],
        fixtureDecorators: ["pytest.fixture"],
        fixtureNameKeyword: "name",
        autouseKeyword: "autouse",
        sharedFixtureFiles: ["conftest.py"],
        reservedParameters: ["self"],
      },
    ],
  };

  const fixtureCalling = (callee: string): string =>
    `import pytest\nfrom app.orders import ${callee}\n\n\n@pytest.fixture(name="order")\ndef made_order():\n    return ${callee}("o-1")\n`;

  it("follows a fixture edited in a file the test imports it from, the same as a run without the cache", async () => {
    write(
      "app/orders.py",
      "def cancel_order(order_id):\n    return order_id\n\n\ndef ship_order(order_id):\n    return order_id\n",
    );
    write("tests/fixtures.py", fixtureCalling("cancel_order"));
    write(
      "tests/test_orders.py",
      "from tests.fixtures import made_order\n\n\ndef test_reads(order):\n    pass\n",
    );
    const run = (cacheDir?: null) =>
      extractPythonProject({
        files: findPythonFiles(tmpDir),
        roots: [tmpDir],
        packs: [pytestLike],
        projectRoot: tmpDir,
        ...(cacheDir === null ? { cacheDir } : {}),
      });

    await run();
    write("tests/fixtures.py", fixtureCalling("ship_order"));
    const replayed = await run();
    const fresh = await run(null);

    expect(replayed.summaries).toEqual(fresh.summaries);
    expect(
      fresh.summaries.some(
        (one) => one.kind === "library" && one.identity.name === "ship_order",
      ),
    ).toBe(true);
  });

  it("finds a fixture in a shared fixture file added since, the same as a run without the cache", async () => {
    write("app/orders.py", "def ship_order(order_id):\n    return order_id\n");
    write("tests/__init__.py", "");
    write(
      "tests/test_orders.py",
      "def test_reads(order):\n    pass\n\n\ndef test_other():\n    pass\n",
    );
    const run = (cacheDir?: null) =>
      extractPythonProject({
        files: findPythonFiles(tmpDir),
        roots: [tmpDir],
        packs: [pytestLike],
        projectRoot: tmpDir,
        ...(cacheDir === null ? { cacheDir } : {}),
      });

    const before = await run(null);
    await run();
    write("tests/conftest.py", fixtureCalling("ship_order"));
    const replayed = await run();
    const fresh = await run(null);

    expect(fresh.summaries).not.toEqual(before.summaries);
    expect(replayed.summaries).toEqual(fresh.summaries);
  });

  it("runs a setUp added to a base class in another file, the same as a run without the cache", async () => {
    const withSetUp: PythonPack = {
      ...pytestLike,
      tests: (pytestLike.tests ?? []).map((one) => ({
        ...one,
        cases: {
          ...one.cases,
          classes: {
            inherits: [{ from: ["unittest"], named: ["TestCase"] }],
            methods: { pattern: "^test" },
          },
          before: { methods: { byName: [], byAncestry: ["setUp"] } },
        },
      })),
    };
    const base = (body: string): string =>
      `import unittest\nfrom app.orders import ship_order\n\n\nclass OrdersCase(unittest.TestCase):\n${body}`;
    write("app/orders.py", "def ship_order(order_id):\n    return order_id\n");
    write("tests/base.py", base("    pass\n"));
    write(
      "tests/test_orders.py",
      "from tests.base import OrdersCase\n\n\nclass Shipping(OrdersCase):\n    def test_ships(self):\n        pass\n",
    );
    const run = (cacheDir?: null) =>
      extractPythonProject({
        files: findPythonFiles(tmpDir),
        roots: [tmpDir],
        packs: [withSetUp],
        projectRoot: tmpDir,
        ...(cacheDir === null ? { cacheDir } : {}),
      });

    const before = await run(null);
    await run();
    write(
      "tests/base.py",
      base('    def setUp(self):\n        ship_order("o-1")\n'),
    );
    const replayed = await run();
    const fresh = await run(null);

    expect(fresh.summaries).not.toEqual(before.summaries);
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});

describe("a cached run over a class with a route it inherits from another file", () => {
  const view = (body: string): string => `class ItemsView:\n${body}`;
  const get = (result: string): string =>
    `    def get(self):\n        return ${result}\n`;
  const post = "    def post(self):\n        return {}\n";

  const run = (cacheDir?: null) =>
    extractPythonProject({
      files: findPythonFiles(tmpDir),
      roots: [tmpDir],
      packs: [
        {
          ...flaskRestxLike,
          discovery: [
            {
              type: "decoratedClassRoute",
              importModule: ["flask_restx"],
              routes: flaskRestxTestRoutes(["flask_restx"]),
            },
          ],
        },
      ],
      projectRoot: tmpDir,
      ...(cacheDir === null ? { cacheDir } : {}),
    });

  it.each([
    ["gives back something else", view(get('{"items": []}'))],
    ["serves one more method", view(get("[]") + post)],
    ["no longer serves the method", view("    pass\n")],
  ])(
    "gives what a run without the cache gives after the base class %s",
    async (_change, edited) => {
      write("app/base.py", view(get("[]")));
      write(
        "app/pens.py",
        'from flask_restx import Namespace\nfrom app.base import ItemsView\n\nns = Namespace("store", path="/store")\n\n\n@ns.route("/pens")\nclass PensView(ItemsView):\n    pass\n',
      );
      const before = await run(null);
      await run();

      write("app/base.py", edited);
      const replayed = await run();
      const fresh = await run(null);

      expect(fresh.summaries).not.toEqual(before.summaries);
      expect(replayed.summaries).toEqual(fresh.summaries);
    },
  );
});

describe("a cached run over a route whose except lists a name from another file", () => {
  const raisingPack: PythonPack = {
    name: "fastapi-test",
    protocol: "http",
    discovery: [
      {
        type: "decoratedFunctionRoute",
        importModule: ["fastapi"],
        routes: fastapiTestRoutes(),
        pathParamSyntax: "braces",
        defaultStatusCode: 200,
        responseStatusCalls: [
          { callee: "fastapi.HTTPException", statusArgument: 0 },
        ],
        libraryExceptions: { "fastapi.HTTPException": {} },
      } as PythonPack["discovery"][number],
    ],
  };

  const route = (fallback: string) =>
    `from fastapi import APIRouter\nfrom app.errors import Caught\nfrom app.helpers import find\n\nrouter = APIRouter()\n\n\n@router.get("/items")\ndef view(x):\n    try:\n        return find(x)\n    except Caught:\n        return ${fallback}\n`;

  function caughtProject(): void {
    write("app/__init__.py", "");
    write(
      "app/errors.py",
      "from fastapi import HTTPException\n\nCaught = HTTPException\n",
    );
    write(
      "app/helpers.py",
      "from fastapi import HTTPException\n\n\ndef find(x):\n    if x:\n        raise HTTPException(404)\n    return x\n",
    );
    write("app/routes.py", route("None"));
  }

  const run = (cacheDir?: null) =>
    extractPythonProject({
      files: findPythonFiles(tmpDir),
      roots: [tmpDir],
      packs: [raisingPack],
      projectRoot: tmpDir,
      ...(cacheDir === null ? { cacheDir } : {}),
    });

  const statuses = (summaries: readonly BehavioralSummary[]) =>
    summaries
      .filter((one) => one.identity.name === "view")
      .flatMap((one) => one.transitions)
      .map(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? output.statusCode.value
          : output.type,
      );

  it("gives a cold run's summaries on a warm run", async () => {
    caughtProject();
    const cold = await run();
    const warm = await run();

    expect(warm.summaries).toEqual(cold.summaries);
  });

  it("gives what a run without the cache gives after the route's file changes", async () => {
    caughtProject();
    await run();
    write("app/routes.py", route("[]"));
    const replayed = await run();
    const fresh = await run(null);

    expect(replayed.summaries).toEqual(fresh.summaries);
  });

  it("gives what a run without the cache gives after the listed name is bound to another class", async () => {
    caughtProject();
    const before = await run(null);
    await run();
    write("app/errors.py", "Caught = KeyError\n");
    const replayed = await run();
    const fresh = await run(null);

    expect(statuses(before.summaries)).not.toContain(404);
    expect(statuses(fresh.summaries)).toContain(404);
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});

describe("a cached run over a route whose app has an error handler in another file", () => {
  const handledPack: PythonPack = {
    name: "fastapi-test",
    protocol: "http",
    discovery: [
      {
        type: "decoratedFunctionRoute",
        importModule: ["fastapi"],
        routes: fastapiTestRoutes(),
        pathParamSyntax: "braces",
        defaultStatusCode: 200,
        responseStatusCalls: [
          { callee: "fastapi.HTTPException", statusArgument: 0 },
        ],
        responseConstructors: [
          {
            callee: "fastapi.responses.JSONResponse",
            statusKeyword: "status_code",
          },
        ],
        wrappers: fastapiTestWrappers(),
      } as PythonPack["discovery"][number],
    ],
  };
  const main = (listed: string): string =>
    `from fastapi import FastAPI
from fastapi.responses import JSONResponse
from app.orders import router

app = FastAPI()
app.include_router(router)


@app.exception_handler(${listed})
async def on_error(request, error):
    return JSONResponse({}, status_code=418)
`;
  const run = (cacheDir?: null) =>
    extractPythonProject({
      files: findPythonFiles(tmpDir),
      roots: [tmpDir],
      packs: [handledPack],
      projectRoot: tmpDir,
      ...(cacheDir === null ? { cacheDir } : {}),
    });
  const handled = (summaries: readonly BehavioralSummary[]): string =>
    JSON.stringify(
      summaries.find((one) => one.identity.name === "orders")?.transitions,
    );

  it("gives what a run without the cache gives after the handler lists another class", async () => {
    write("app/__init__.py", "");
    write("app/main.py", main("KeyError"));
    write(
      "app/orders.py",
      'from fastapi import APIRouter\n\nrouter = APIRouter()\n\n\n@router.get("/orders")\ndef orders():\n    raise ValueError("x")\n',
    );
    const before = await run(null);
    await run();
    write("app/main.py", main("ValueError"));
    const replayed = await run();
    const fresh = await run(null);

    expect(handled(before.summaries)).not.toContain("418");
    expect(handled(fresh.summaries)).toContain("418");
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});

describe("a cached run over routes sharing a callable-instance dependency", () => {
  const validatingPack: PythonPack = {
    name: "fastapi-test",
    protocol: "http",
    discovery: [
      {
        type: "decoratedFunctionRoute",
        importModule: ["fastapi"],
        routes: fastapiTestRoutes(),
        pathParamSyntax: "braces",
        injectedParameterCallees: ["Depends"],
        defaultStatusCode: 200,
        validationFailureStatus: 422,
        responseStatusCalls: [
          { callee: "fastapi.HTTPException", statusArgument: 0 },
        ],
        wrappers: fastapiTestWrappers(),
      } as PythonPack["discovery"][number],
    ],
  };

  const run = (diagnostics?: CacheDiagnostic[], cacheDir?: null) =>
    extractPythonProject({
      files: findPythonFiles(tmpDir),
      roots: [tmpDir],
      packs: [validatingPack],
      projectRoot: tmpDir,
      ...(diagnostics === undefined
        ? {}
        : { onCacheDiagnostic: (d) => diagnostics.push(d) }),
      ...(cacheDir === null ? { cacheDir } : {}),
    });

  it("replays route files when an unrelated part of the dependency file changes, and re-extracts when its signature changes", async () => {
    const perms = (sig: string, extra: string) =>
      `import fastapi\nfrom fastapi import HTTPException, Request\n\n\nclass Guard:\n    def __call__(${sig}):\n        raise HTTPException(403)\n\n${extra}`;
    write("app/__init__.py", "");
    write(
      "app/perms.py",
      perms("self, request: fastapi.Request", "FLAG = 1\n"),
    );
    write(
      "app/routes.py",
      'from fastapi import FastAPI, Depends\nfrom app.perms import Guard\n\napp = FastAPI()\n\n\n@app.get("/items", dependencies=[Depends(Guard())])\ndef items():\n    return []\n',
    );
    const diagnostics: CacheDiagnostic[] = [];
    await run(diagnostics);

    // Edit outside Guard.__call__: routes.py should replay.
    write(
      "app/perms.py",
      perms("self, request: fastapi.Request", "FLAG = 2\n"),
    );
    const bodyEdited = await run(diagnostics);
    const bodyFresh = await run(undefined, null);
    expect(bodyEdited.summaries).toEqual(bodyFresh.summaries);
    expect(diagnostics[1]?.kind).toBe("partial");
    expect(diagnostics[1]?.partial?.rootsReextracted).toBe(1);

    // Edit Guard.__call__'s signature to add a validated query parameter: routes.py must re-extract.
    write(
      "app/perms.py",
      perms(
        "self, request: fastapi.Request, limit: int = fastapi.Query(default=10)",
        "FLAG = 2\n",
      ),
    );
    const sigEdited = await run(diagnostics);
    const sigFresh = await run(undefined, null);
    expect(sigEdited.summaries).toEqual(sigFresh.summaries);
    expect(
      sigEdited.summaries
        .find((one) => one.identity.name === "items")
        ?.transitions.some(
          (t) =>
            t.output.type === "response" &&
            t.output.statusCode?.type === "literal" &&
            t.output.statusCode.value === 422,
        ),
    ).toBe(true);
  });

  it("re-extracts a route when a local model referenced by its dependency signature changes", async () => {
    const deps = (fieldLine: string) =>
      `from pydantic import BaseModel\n\n\nclass Payload(BaseModel):\n    ${fieldLine}\n\n\ndef check(body: Payload):\n    return body\n`;
    write("app/__init__.py", "");
    write("app/deps.py", deps("name: str"));
    write(
      "app/routes.py",
      'from fastapi import FastAPI, Depends\nfrom app.deps import check\n\napp = FastAPI()\n\n\n@app.post("/items", dependencies=[Depends(check)])\ndef create_item():\n    return {}\n',
    );
    await run();
    write("app/deps.py", deps("count: int"));
    const replayed = await run();
    const fresh = await run(undefined, null);
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});
