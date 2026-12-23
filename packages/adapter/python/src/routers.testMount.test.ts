/**
 * Routers that test code mounts. Where a test serves a router production
 * makes says nothing about where production serves it, so each of those
 * cases gives the same routes as the project without its tests.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fastapiTestRoutes } from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestPattern } from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./index.js";

import type { PythonPack } from "./pack.js";

/** The two packs, written here rather than imported, because an adapter does not depend on a pack. */
const PACKS: PythonPack[] = [
  {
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
  },
  {
    name: "flask-restx-test",
    protocol: "http",
    discovery: [flaskRestxTestPattern()],
  },
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

type Files = Readonly<Record<string, string>>;

/** Each route as its handler and its method and path, with why it has no path when it has none. */
async function routesOf(files: Files): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "test-mount-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: PACKS,
    roots: [dir],
    workspaceRoot: dir,
  });
  return summaries.flatMap(({ identity, gaps }) => {
    const semantics = identity.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      return [];
    }
    const why = semantics.path || gaps[0]?.description || "no reason";
    return [`${identity.name}: ${semantics.method} ${why}`];
  });
}

const FASTAPI_ORDERS = `from fastapi import APIRouter

orders = APIRouter()


@orders.get("/orders")
def list_orders():
    return []
`;

const FASTAPI_MAIN = `from fastapi import FastAPI
from app.orders import orders

app = FastAPI()
app.include_router(orders)
`;

const RESTX_ORDERS = `from flask import Blueprint
from flask_restx import Api, Namespace, Resource

bp = Blueprint("orders", __name__)
api = Api(bp)
ns = Namespace("orders", path="/orders")
api.add_namespace(ns)


@ns.route("/all")
class Orders(Resource):
    def get(self):
        return []
`;

const RESTX_MAIN = `from flask import Flask
from app.orders import bp

app = Flask(__name__)
app.register_blueprint(bp)
`;

const FASTAPI: Files = {
  "app/orders.py": FASTAPI_ORDERS,
  "app/main.py": FASTAPI_MAIN,
};

const RESTX: Files = {
  "app/orders.py": RESTX_ORDERS,
  "app/main.py": RESTX_MAIN,
};

const NOT_MOUNTED =
  /^list_orders: GET .* is never mounted through a single variable binding/;

describe("a router production makes and a test mounts", () => {
  it.each<{ how: string; production: Files; tests: Files; served: RegExp }>([
    {
      how: "on an app the test function builds",
      production: FASTAPI,
      tests: {
        "tests/test_orders.py": `from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.orders import orders


def test_lists_orders():
    app = FastAPI()
    app.include_router(orders, prefix="/api")
    assert TestClient(app).get("/api/orders").status_code == 200
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "at the top of the test file",
      production: FASTAPI,
      tests: {
        "tests/test_orders.py": `from fastapi import FastAPI
from app.orders import orders

app = FastAPI()
app.include_router(orders, prefix="/api")
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "in a fixture in conftest.py",
      production: FASTAPI,
      tests: {
        "tests/conftest.py": `import pytest
from fastapi import FastAPI
from app.orders import orders


@pytest.fixture
def app():
    app = FastAPI()
    app.include_router(orders, prefix="/api")
    return app
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "through a router the test builds",
      production: FASTAPI,
      tests: {
        "tests/test_orders.py": `from fastapi import APIRouter, FastAPI
from app.orders import orders

outer = APIRouter(prefix="/outer")
outer.include_router(orders, prefix="/api")
app = FastAPI()
app.include_router(outer)
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "on production's own app",
      production: FASTAPI,
      tests: {
        "tests/test_orders.py": `from app.main import app
from app.orders import orders

app.include_router(orders, prefix="/api")
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "in a loop over a list suss can't read",
      production: {
        ...FASTAPI,
        "app/main.py": `from fastapi import FastAPI
from app.orders import orders


def create_app():
    app = FastAPI()
    app.include_router(orders)
    return app
`,
      },
      tests: {
        "conftest.py": `from fastapi import FastAPI
from somewhere import load


def build():
    app = FastAPI()
    for router in load():
        app.include_router(router, prefix="/api")
    return app
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "by calling production's function that mounts it",
      production: {
        "app/orders.py": FASTAPI_ORDERS,
        "app/setup.py": `from app.orders import orders


def add_routes(parent):
    parent.include_router(orders)
`,
        "app/main.py": `from fastapi import FastAPI
from app.setup import add_routes

app = FastAPI()
add_routes(app)
`,
      },
      tests: {
        "tests/test_orders.py": `from fastapi import APIRouter, FastAPI
from app.setup import add_routes

outer = APIRouter(prefix="/outer")
add_routes(outer)
app = FastAPI()
app.include_router(outer)
`,
      },
      served: /^list_orders: GET \/orders$/,
    },
    {
      how: "by calling a function production never calls",
      production: {
        "app/orders.py": FASTAPI_ORDERS,
        "app/setup.py": `from app.orders import orders


def add_routes(parent):
    parent.include_router(orders)
`,
      },
      tests: {
        "tests/test_orders.py": `from fastapi import FastAPI
from app.setup import add_routes

app = FastAPI()
add_routes(app)
`,
      },
      served: NOT_MOUNTED,
    },
    {
      how: "while production never mounts it",
      production: { "app/orders.py": FASTAPI_ORDERS },
      tests: {
        "tests/test_orders.py": `from fastapi import FastAPI
from app.orders import orders

app = FastAPI()
app.include_router(orders, prefix="/api")
`,
      },
      served: NOT_MOUNTED,
    },
    {
      how: "by registering its blueprint a second time",
      production: RESTX,
      tests: {
        "tests/test_orders.py": `from flask import Flask
from app.orders import bp


def test_lists_orders():
    app = Flask(__name__)
    app.register_blueprint(bp, url_prefix="/api")
`,
      },
      served: /^Orders\.get: GET \/orders\/all$/,
    },
    {
      how: "by registering a blueprint production never registers",
      production: { "app/orders.py": RESTX_ORDERS },
      tests: {
        "tests/test_orders.py": `from flask import Flask
from app.orders import bp


def test_lists_orders():
    app = Flask(__name__)
    app.register_blueprint(bp, url_prefix="/api")
`,
      },
      served: /^Orders\.get: GET \/orders\/all$/,
    },
    {
      how: "by adding its namespace to an API of the test's",
      production: RESTX,
      tests: {
        "tests/test_orders.py": `from flask import Flask
from flask_restx import Api
from app.orders import ns


def test_lists_orders():
    app = Flask(__name__)
    api = Api(app, prefix="/api")
    api.add_namespace(ns)


def test_lists_orders_elsewhere():
    app = Flask(__name__)
    api = Api(app)
    api.add_namespace(ns, path="/elsewhere")
`,
      },
      served: /^Orders\.get: GET \/orders\/all$/,
    },
    {
      how: "by handing production's API to an app of the test's",
      production: {
        "app/orders.py": RESTX_ORDERS.replace("Api(bp)", "Api()"),
        "app/main.py": `from flask import Flask
from app.orders import api

app = Flask(__name__)
api.init_app(app)
`,
      },
      tests: {
        "tests/conftest.py": `from flask import Flask
from app.orders import api

app = Flask(__name__)
api.init_app(app)
`,
      },
      served: /^Orders\.get: GET \/orders\/all$/,
    },
  ])("keeps production's route when the test mounts it $how", async (one) => {
    const routes = await routesOf({ ...one.production, ...one.tests });

    expect(routes).toEqual([expect.stringMatching(one.served)]);
    expect(routes).toEqual(await routesOf(one.production));
  });

  it("gives a router a test makes the path the test serves it at", async () => {
    const routes = await routesOf({
      ...FASTAPI,
      "tests/test_errors.py": `from fastapi import APIRouter, FastAPI
from app.main import app as production

failing = APIRouter()


@failing.get("/fails")
def fail():
    raise ValueError


app = FastAPI()
app.include_router(failing, prefix="/errors")
production.include_router(failing, prefix="/live")
`,
    });

    expect(routes.sort()).toEqual([
      "fail: GET /errors/fails",
      "fail: GET /live/fails",
      "list_orders: GET /orders",
    ]);
  });

  it("counts a mount in a test folder's helper when production imports the helper, through another file too", async () => {
    const helper = `from app.orders import orders


def add_routes(app):
    app.include_router(orders, prefix="/api")
`;
    const main = `from fastapi import FastAPI
from tests.setup import add_routes

app = FastAPI()
add_routes(app)
`;

    expect(
      await routesOf({
        "app/orders.py": FASTAPI_ORDERS,
        "app/main.py": main,
        "tests/setup.py": helper,
      }),
    ).toEqual(["list_orders: GET /api/orders"]);
    expect(
      await routesOf({
        "app/orders.py": FASTAPI_ORDERS,
        "app/main.py": main,
        "tests/setup.py": "from tests.routes import add_routes\n",
        "tests/routes.py": helper,
      }),
    ).toEqual(["list_orders: GET /api/orders"]);
  });
});
