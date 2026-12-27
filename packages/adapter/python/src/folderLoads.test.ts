import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Evaluator } from "@suss/values";

import { fastapiTestRoutes } from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestPattern } from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./index.js";

import type { ExtractPythonResult } from "./index.js";
import type { PythonPack } from "./pack.js";

const fastapiLike: PythonPack = {
  name: "fastapi-test",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
      defaultStatusCode: 200,
    } as PythonPack["discovery"][number],
  ],
};

const flaskRestxLike: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [flaskRestxTestPattern()],
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function runOf(
  files: Record<string, string>,
  pack: PythonPack = fastapiLike,
): Promise<ExtractPythonResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "folder-loads-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  return extractPythonProject({
    files: findPythonFiles(dir),
    packs: [pack],
    roots: [dir],
    workspaceRoot: dir,
  });
}

async function pathsOf(
  files: Record<string, string>,
  pack: PythonPack = fastapiLike,
): Promise<(string | null)[]> {
  return pathsIn(await runOf(files, pack));
}

function pathsIn({ summaries }: ExtractPythonResult): (string | null)[] {
  return summaries
    .map((summary) => summary.identity.boundaryBinding?.semantics)
    .flatMap((semantics) =>
      semantics?.name === "rest" ? [semantics.path] : [],
    )
    .sort();
}

/** A router with one route, which is served below the prefix it's mounted under. */
function routerAt(at: string, name = "router"): string {
  return `
from fastapi import APIRouter

${name} = APIRouter()


@${name}.get("${at}")
def show():
    return {}
`;
}

const PACKAGE = {
  "app/__init__.py": "",
  "app/routers/__init__.py": "",
  "app/routers/orders.py": routerAt("/one"),
  "app/routers/users.py": routerAt("/two"),
  "app/routers/_draft.py": routerAt("/draft"),
};

const START = `
import glob
import importlib
import os
import pkgutil
from importlib import import_module
from pathlib import Path

from fastapi import FastAPI

import app.routers as routers

app = FastAPI()
HERE = os.path.dirname(__file__)
`;

const EACH_UNDER_ITS_NAME = ["/orders/one", "/users/two"];

describe("routers in the modules of a package", () => {
  it.each([
    [
      "iter_modules over the package's path",
      `
for found in pkgutil.iter_modules(routers.__path__):
    if found.name.startswith("_"):
        continue
    module = importlib.import_module(f"app.routers.{found.name}")
    app.include_router(module.router, prefix=f"/{found.name}")
`,
    ],
    [
      "iter_modules taken apart, with the package's name in front",
      `
for _, name, is_package in pkgutil.iter_modules(routers.__path__, routers.__name__ + "."):
    short = name.split(".")[-1]
    if not is_package and not short.startswith("_"):
        module = import_module(name)
        app.include_router(module.router, prefix="/" + short)
`,
    ],
    [
      "walk_packages over a folder",
      `
for info in pkgutil.walk_packages([os.path.join(HERE, "routers")]):
    if info.name[0] != "_":
        module = importlib.import_module("." + info.name, package="app.routers")
        app.include_router(getattr(module, "router"), prefix=f"/{info.name}")
`,
    ],
    [
      "listdir with the ending cut off",
      `
for file in sorted(os.listdir(os.path.join(HERE, "routers"))):
    if file.endswith(".py") and not file.startswith(("_", ".")):
        name = file[:-3]
        module = importlib.import_module("app.routers." + name)
        app.include_router(module.router, prefix=f"/{name}")
`,
    ],
    [
      "listdir of a path from where the program starts",
      `
for file in os.listdir("app/routers"):
    name, ending = os.path.splitext(file)
    if ending != ".py" or name in ("__init__", "_draft"):
        continue
    module = importlib.import_module(f"app.routers.{name}")
    app.include_router(module.router, prefix="/{}".format(name))
`,
    ],
    [
      "a comprehension over the listing",
      `
names = [
    file.replace(".py", "")
    for file in os.listdir(os.path.join(HERE, "routers"))
    if file.endswith(".py") and "_" not in file
]
for name in names:
    module = importlib.import_module(f"app.routers.{name}")
    app.include_router(module.router, prefix=f"/{name}")
`,
    ],
    [
      "modules that a comprehension imports",
      `
modules = [
    importlib.import_module(f"app.routers.{name}")
    for _, name, _ in pkgutil.iter_modules(routers.__path__)
    if name != "_draft"
]
for module in modules:
    app.include_router(module.router, prefix="/" + module.__name__.rsplit(".", 1)[1])
`,
    ],
    [
      "Path.glob",
      `
for file in (Path(__file__).resolve().parent / "routers").glob("*.py"):
    if file.stem.startswith("_"):
        continue
    module = importlib.import_module(f"app.routers.{file.stem}")
    app.include_router(module.router, prefix=f"/{file.stem}")
`,
    ],
    [
      "glob.glob with a list in __init__",
      `
paths = glob.glob(os.path.join(HERE, "routers", "[a-z]*.py"))
for name in [os.path.basename(one)[:-3] for one in paths]:
    module = importlib.import_module(f"app.routers.{name}")
    app.include_router(module.router, prefix=f"/{name}")
`,
    ],
    [
      "scandir in a with statement",
      `
with os.scandir("app/routers") as entries:
    for entry in entries:
        name = entry.name[:-3]
        module = import_module(f"app.routers.{name}") if name[0] != "_" else None
        if module is not None:
            app.include_router(module.router, prefix=f"/{name}")
`,
    ],
    [
      "a prefix and a router that are written with and and or",
      `
for name in ["orders", "users", "_draft"]:
    module = import_module(f"app.routers.{name}")
    router = getattr(module, "api", None) or module.router
    name.startswith("_") or app.include_router(router, prefix=f"/{name}")
`,
    ],
    [
      "a file loaded by its path",
      `
for file in Path(HERE, "routers").iterdir():
    if file.suffix == ".py" and not file.name.startswith("_"):
        spec = importlib.util.spec_from_file_location(file.stem, file)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        app.include_router(module.router, prefix=f"/{file.stem}")
`,
    ],
    [
      "a function that gets the app and a path, and reads the folders above it",
      `
def include(target, file):
    module = import_module(f"{file.parent.parent.name}.{file.parent.name}.{file.stem}")
    target.include_router(module.router, prefix=f"/{file.stem}")


for file in (Path(__file__).parents[0] / "routers").iterdir():
    if file.suffix == ".py" and not file.stem.startswith("_"):
        include(app, file)
`,
    ],
    [
      "a function that gets the app and the package",
      `
def include_all(target, package):
    for found in pkgutil.iter_modules(package.__path__):
        module = importlib.import_module(f"{package.__name__}.{found.name}")
        router = getattr(module, "router", None)
        if router is None or found.name.startswith("_"):
            continue
        target.include_router(router, prefix=f"/{found.name}")


include_all(app, routers)
`,
    ],
    [
      "a function above the list it reads",
      `
def include_all(target):
    for name in NAMES:
        module = importlib.import_module(f"app.routers.{name}")
        target.include_router(module.router, prefix=f"/{name}")


NAMES = ["orders", "users"]
include_all(app)
`,
    ],
    [
      "two functions that call each other",
      `
def walk(package):
    for found in pkgutil.iter_modules(package.__path__):
        visit(package, found.name, found.ispkg)


def visit(package, name, is_package):
    module = importlib.import_module(f"{package.__name__}.{name}")
    if is_package:
        walk(module)
    elif not name.startswith("_"):
        app.include_router(module.router, prefix=f"/{name}")


walk(routers)
`,
    ],
    [
      "a function beside the loop, with a statement after it",
      `
PACKAGE = "app.routers."


def module_of(name):
    return PACKAGE + name


for name in ["orders", "users"]:
    app.include_router(import_module(module_of(name)).router, prefix=f"/{name}")
app.title = "shop"
`,
    ],
    [
      "a function in the function with the loop, with a statement after it",
      `
PACKAGE = "app.routers."


def include_all(target):
    def module_of(name):
        return PACKAGE + name

    for name in ["orders", "users"]:
        module = import_module(module_of(name))
        target.include_router(module.router, prefix=f"/{name}")
    target.title = "shop"


include_all(app)
`,
    ],
  ])("mounts each one under its name with %s", async (_form, loop) => {
    const run = await runOf({ ...PACKAGE, "app/main.py": START + loop });
    expect(pathsIn(run)).toEqual(expect.arrayContaining(EACH_UNDER_ITS_NAME));
    expect(run.unread.functionsUnread).toEqual([]);
  });

  it("leaves out a module that a condition passes over, or that has no router", async () => {
    const served = await pathsOf({
      ...PACKAGE,
      "app/routers/helpers.py": "LIMIT = 10\n",
      "app/main.py": `${START}
for found in pkgutil.iter_modules(routers.__path__):
    if found.name.startswith("_"):
        continue
    module = importlib.import_module(f"app.routers.{found.name}")
    if hasattr(module, "router"):
        app.include_router(module.router, prefix="/api")
`,
    });
    expect(served).toEqual(expect.arrayContaining(["/api/one", "/api/two"]));
    expect(served).not.toContain("/api/draft");
  });

  it("lists the function whose loop suss throws on, and reads the rest of the file", async () => {
    const original = Evaluator.prototype.evaluate;
    const evaluate = vi
      .spyOn(Evaluator.prototype, "evaluate")
      .mockImplementation(function (this: Evaluator<object>, node, options) {
        if (options?.given !== undefined) {
          throw new RangeError("Maximum call stack size exceeded");
        }
        return original.call(this, node, options);
      });
    const { summaries, unread } = await runOf({
      ...PACKAGE,
      "app/main.py": `${START}

def include_all(target):
    for name in ["orders", "users"]:
        module = import_module(f"app.routers.{name}")
        target.include_router(module.router, prefix=f"/{name}")


include_all(app)


@app.get("/health")
def health():
    return {}
`,
    }).finally(() => evaluate.mockRestore());

    expect(
      summaries.map((one) => one.identity.boundaryBinding?.semantics),
    ).toContainEqual(expect.objectContaining({ path: "/health" }));
    expect(unread.filesSkipped).toEqual([]);
    expect(unread.functionsUnread).toEqual([
      {
        file: expect.stringMatching(/app\/main\.py$/),
        line: 17,
        name: "include_all",
        missing: "calls",
        message: "Maximum call stack size exceeded",
      },
    ]);
  });

  it("mounts nothing under a wrong prefix when a loop's pattern has a starred name", async () => {
    const served = await pathsOf({
      ...PACKAGE,
      "app/main.py": `${START}
for name, *rest, last in [("orders", "x", "y", "z"), ("users", "x", "y", "z")]:
    module = importlib.import_module(f"app.routers.{name}")
    app.include_router(module.router, prefix="/" + last)
`,
    });
    expect(served.filter((one) => one !== null)).toEqual([]);
  });

  it("reads a prefix that each module has", async () => {
    expect(
      await pathsOf({
        ...PACKAGE,
        "app/routers/orders.py": `${routerAt("/one")}\nPREFIX = "/shop"\n`,
        "app/routers/users.py": `${routerAt("/two")}\nPREFIX = "/people"\n`,
        "app/main.py": `${START}
for name in ["orders", "users"]:
    module = importlib.import_module(f"app.routers.{name}")
    app.include_router(module.router, prefix=module.PREFIX)
`,
      }),
    ).toEqual(expect.arrayContaining(["/people/two", "/shop/one"]));
  });

  it("finds the routes that each module's function adds to the app", async () => {
    expect(
      await pathsOf({
        "app/__init__.py": "",
        "app/routers/__init__.py": "",
        "app/routers/orders.py":
          'def setup(app):\n    @app.get("/one")\n    def one():\n        return {}\n',
        "app/routers/users.py":
          'def setup(app):\n    @app.get("/two")\n    def two():\n        return {}\n',
        "app/routers/items.py":
          'def setup(app):\n    more(app)\n\n\ndef more(app):\n    @app.get("/three")\n    def three():\n        return {}\n',
        "app/main.py": `${START}
for found in pkgutil.iter_modules(routers.__path__):
    module = importlib.import_module(f"app.routers.{found.name}")
    module.setup(app)
`,
      }),
    ).toEqual(["/one", "/three", "/two"]);
  });

  it("reads the namespaces of a table that joins its paths another way", async () => {
    const namespace = (name: string): string => `
from flask_restx import Namespace, Resource

api = Namespace("${name}", path="/${name}")


@api.route("/<int:id>")
class One(Resource):
    def get(self, id):
        pass
`;
    expect(
      await pathsOf(
        {
          "app/__init__.py": "",
          "app/spaces/__init__.py": "",
          "app/spaces/orders.py": namespace("orders"),
          "app/spaces/users.py": namespace("users"),
          "app/main.py": `
import importlib
import pkgutil

from flask import Flask
from flask_restx import Api

from app import spaces

app = Flask(__name__)
api = Api(app)

for found in pkgutil.iter_modules(spaces.__path__):
    module = importlib.import_module(f"app.spaces.{found.name}")
    api.add_namespace(module.api)
`,
        },
        flaskRestxLike,
      ),
    ).toEqual(["/orders/{id}", "/users/{id}"]);
  });
});
