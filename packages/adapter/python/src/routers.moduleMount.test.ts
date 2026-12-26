import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fastapiTestRoutes } from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestPattern } from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./index.js";

import type { PythonPack } from "./pack.js";

/** A fastapi-shaped pack, written here rather than imported, because an adapter does not depend on a pack. */
const fastapiLike: PythonPack = {
  name: "fastapi-test",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
    },
  ],
};

/**
 * A flask-restx shaped pack, written here rather than imported, because an
 * adapter does not depend on a pack. Its blueprint states the prefix a
 * namespace's routes are served under.
 */
const flaskRestxLike: PythonPack = {
  name: "flask-restx-test",
  protocol: "http",
  discovery: [flaskRestxTestPattern()],
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function summariesOf(
  files: Record<string, string>,
  packs: PythonPack[] = [fastapiLike],
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "module-mount-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs,
    roots: [dir],
    workspaceRoot: dir,
  });
  return summaries;
}

function pathOf(
  summaries: Awaited<ReturnType<typeof summariesOf>>,
  name: string,
) {
  const summary = summaries.find((s) => s.identity.name === name);
  const semantics = summary?.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? semantics.path : undefined;
}

const ordersModule = [
  "from fastapi import APIRouter",
  "",
  'router = APIRouter(prefix="/orders")',
  "",
  "",
  '@router.get("/{order_id}")',
  "def read_order(order_id: int):",
  "    pass",
  "",
].join("\n");

describe("a mount written through the module that defines the router", () => {
  it("mounts each `module.router` a loader in another file returns to a loop", async () => {
    const summaries = await summariesOf({
      "app/__init__.py": "",
      "app/routes/__init__.py": "",
      "app/routes/orders.py": ordersModule,
      "app/routes/users.py": ordersModule
        .replace('"/orders"', '"/users"')
        .replace("read_order(order_id", "read_user(order_id"),
      "app/loader.py": [
        "from app.routes import orders, users",
        "",
        "",
        "def load_routers():",
        "    return [orders.router, users.router]",
        "",
      ].join("\n"),
      "app/main.py": [
        "from fastapi import FastAPI",
        "from app import loader",
        "",
        "",
        "def create_app():",
        "    app = FastAPI()",
        "    for mounted in loader.load_routers():",
        '        app.include_router(mounted, prefix="/api")',
        "    return app",
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBe("/api/orders/{order_id}");
    expect(pathOf(summaries, "read_user")).toBe("/api/users/{order_id}");
  });

  it("follows `orders.router` to the construction in the orders module", async () => {
    const summaries = await summariesOf({
      "orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "import orders",
        "",
        "app = FastAPI()",
        'app.include_router(orders.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBe("/api/orders/{order_id}");
  });

  it("follows a module brought in with `from pkg import orders`", async () => {
    const summaries = await summariesOf({
      "pkg/__init__.py": "",
      "pkg/orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "from pkg import orders",
        "",
        "app = FastAPI()",
        'app.include_router(orders.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBe("/api/orders/{order_id}");
  });

  it("follows the same mount written inside an app factory", async () => {
    const summaries = await summariesOf({
      "orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "import orders",
        "",
        "",
        "def create_app():",
        "    app = FastAPI()",
        '    app.include_router(orders.router, prefix="/api")',
        "    return app",
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBe("/api/orders/{order_id}");
  });

  it("leaves a two-hop attribute unread rather than guessing", async () => {
    const summaries = await summariesOf({
      "pkg/__init__.py": "",
      "pkg/orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "import pkg",
        "",
        "app = FastAPI()",
        'app.include_router(pkg.orders.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBeNull();
  });

  it("says nothing for an attribute on a name nothing declares", async () => {
    const summaries = await summariesOf({
      "orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        'app.include_router(missing.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBeNull();
  });

  it("says nothing when the module is imported and its file is not in the run", async () => {
    const summaries = await summariesOf({
      "orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "import vendor_routes",
        "",
        "app = FastAPI()",
        'app.include_router(vendor_routes.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBeNull();
  });

  it("says nothing for an attribute on a name that is not a module", async () => {
    const summaries = await summariesOf({
      "orders.py": ordersModule,
      "main.py": [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "holder = object()",
        'app.include_router(holder.router, prefix="/api")',
        "",
      ].join("\n"),
    });
    expect(pathOf(summaries, "read_order")).toBeNull();
  });
});

describe("a function that registers routes on the app it is given", () => {
  const routesModule = [
    "def register(app, prefix):",
    '    @app.get(f"{prefix}/orders")',
    "    def list_orders():",
    "        return []",
    "",
  ].join("\n");

  function appCalling(statement: string, call: string): string {
    return [
      "from fastapi import FastAPI",
      statement,
      "",
      "app = FastAPI()",
      `${call}(app, "/v1")`,
      "",
    ].join("\n");
  }

  it.each([
    ["by its name", "from routes import register", "register"],
    ["through its module", "import routes", "routes.register"],
    [
      "through its module under another name",
      "import routes as shop",
      "shop.register",
    ],
  ])("reads the prefix the app passes it %s", async (_how, statement, call) => {
    const summaries = await summariesOf({
      "routes.py": routesModule,
      "main.py": appCalling(statement, call),
    });
    expect(pathOf(summaries, "list_orders")).toBe("/v1/orders");
  });
});

describe("a blueprint the app module imports from the module that built it", () => {
  it("puts the blueprint's prefix in front of the namespace's routes", async () => {
    const summaries = await summariesOf(
      {
        "blueprints.py": [
          "from flask import Blueprint",
          "",
          'api_bp = Blueprint("api", __name__, url_prefix="/api/v1")',
          "",
        ].join("\n"),
        "main.py": [
          "from flask import Flask",
          "from flask_restx import Api, Namespace",
          "",
          "from blueprints import api_bp",
          "",
          "app = Flask(__name__)",
          "api = Api(api_bp)",
          'ns = Namespace("orders", path="/orders")',
          "",
          "",
          '@ns.route("/<int:order_id>")',
          "class OrderDetail:",
          "    def get(self, order_id):",
          "        pass",
          "",
          "",
          "api.add_namespace(ns)",
          "app.register_blueprint(api_bp)",
          "",
        ].join("\n"),
      },
      [flaskRestxLike],
    );
    expect(pathOf(summaries, "OrderDetail.get")).toBe(
      "/api/v1/orders/{order_id}",
    );
  });
});
