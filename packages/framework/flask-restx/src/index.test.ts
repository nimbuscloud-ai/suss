import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readServedBesideMetadata } from "@suss/behavioral-ir";

import {
  flaskRestxChecks,
  flaskRestxFramework,
  flaskRestxRoutes,
  flaskRestxWrappers,
  RESPONSE_CONSTRUCTORS,
  ROUTER_UNREAD,
} from "./index.js";

describe("flaskRestxFramework", () => {
  it("accepts flask_restx's own module by default", () => {
    const pack = flaskRestxFramework();
    expect(pack.name).toBe("flask-restx");
    expect(pack.version).toBe("8");
    expect(pack.protocol).toBe("http");
    expect(pack.discovery).toEqual([
      {
        type: "decoratedClassRoute",
        importModule: ["flask_restx"],
        routes: {
          table: flaskRestxRoutes(["flask_restx"]),
          unread: ROUTER_UNREAD,
        },
        pathParamSyntax: "flaskConverters",
        defaultStatusCode: 200,
        statusFromReturnedTuple: true,
        responseStatusCalls: [
          { callee: "flask_restx.abort", statusKeyword: "code", default: 500 },
          {
            callee: "flask_restx.errors.abort",
            statusKeyword: "code",
            default: 500,
          },
          {
            callee: "abort",
            on: expect.anything(),
            statusKeyword: "code",
            default: 500,
          },
          { callee: "flask.abort", statusKeyword: "code" },
          { callee: "werkzeug.exceptions.abort", statusKeyword: "status" },
        ].map(({ default: defaultStatusCode, ...call }) => ({
          ...call,
          ...(defaultStatusCode === undefined ? {} : { defaultStatusCode }),
          statusArgument: 0,
          raises: true,
          raisedClass: "werkzeug.exceptions.HTTPException",
          raisesOnlyListed: {},
        })),
        libraryExceptions: expect.objectContaining({
          "werkzeug.exceptions.HTTPException": { statusAttribute: "code" },
          "werkzeug.exceptions.NotFound": {
            extends: "werkzeug.exceptions.HTTPException",
            status: 404,
          },
        }),
        handledByLibrary: {
          classes: ["werkzeug.exceptions.HTTPException"],
          turn: "beforeDefault",
        },
        responseConstructors: RESPONSE_CONSTRUCTORS,
        statusWrites: { attributes: ["status_code", "status"] },
        wrappers: flaskRestxWrappers(["flask_restx"]),
        checkingDecorators: flaskRestxChecks(["flask_restx"]),
      },
    ]);
  });

  it("adds a project's wrapper modules alongside flask_restx's own", () => {
    const pack = flaskRestxFramework({
      wrapperModules: ["myapp.wrappers.restx"],
    });
    const [pattern] = pack.discovery;
    expect(pattern?.type).toBe("decoratedClassRoute");
    expect(
      pattern?.type === "decoratedClassRoute" && pattern.importModule,
    ).toEqual(["flask_restx", "myapp.wrappers.restx"]);
    expect(pattern?.routes.table.from).toEqual([
      "flask_restx",
      "myapp.wrappers.restx",
    ]);
  });

  it("serves a resource method under its name upper-cased, for every method a resource can write", () => {
    const route = flaskRestxRoutes(["flask_restx"]).roles.route;
    expect(route?.role === "serves" && route.methods).toEqual({
      members: ["get", "post", "put", "delete", "patch", "head", "options"],
    });
  });

  it("is the module's default export too", async () => {
    const mod = await import("./index.js");
    expect(mod.default).toBe(flaskRestxFramework);
  });
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("the path the shipped pack composes for a blueprint-mounted route", () => {
  /** A project on disk, since the mount is read through the facts a run emits. */
  async function servedPath(files: Record<string, string>, name: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flask-restx-"));
    tempDirs.push(dir);
    for (const [file, source] of Object.entries(files)) {
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, source);
    }
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      packs: [flaskRestxFramework()],
      roots: [dir],
      workspaceRoot: dir,
    });
    const semantics = summaries.find(
      (summary) => summary.identity.name === name,
    )?.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest" ? semantics.path : undefined;
  }

  /** One file that opens with the library's imports, states the setup, and declares one route on a namespace. */
  async function pathOf(setup: string[], name: string) {
    return servedPath(
      {
        "main.py": [
          "from flask import Blueprint, Flask",
          "from flask_restx import Api, Namespace",
          "",
          ...setup,
          'ns = Namespace("orders", path="/orders")',
          "",
          "",
          '@ns.route("/<int:order_id>")',
          "class OrderDetail:",
          "    def get(self, order_id):",
          "        return {}",
          "",
          "",
          "api.add_namespace(ns)",
          "",
        ].join("\n"),
      },
      name,
    );
  }

  it("puts the blueprint's prefix in front of the namespace's path", async () => {
    expect(
      await pathOf(
        [
          'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
          "app = Flask(__name__)",
          "api = Api(bp)",
          "app.register_blueprint(bp)",
        ],
        "OrderDetail.get",
      ),
    ).toBe("/api/v1/orders/{order_id}");
  });

  it("serves a trailing slash on the blueprint's prefix at the merged path", async () => {
    expect(
      await pathOf(
        [
          'bp = Blueprint("api", __name__, url_prefix="/api/v1/")',
          "app = Flask(__name__)",
          "api = Api(bp)",
          "app.register_blueprint(bp)",
        ],
        "OrderDetail.get",
      ),
    ).toBe("/api/v1/orders/{order_id}");
  });

  it("merges both doubled slashes when the blueprint's prefix and the Api's both trail", async () => {
    expect(
      await pathOf(
        [
          'bp = Blueprint("api", __name__, url_prefix="/api/v1/")',
          "app = Flask(__name__)",
          'api = Api(bp, prefix="/extra/")',
          "app.register_blueprint(bp)",
        ],
        "OrderDetail.get",
      ),
    ).toBe("/api/v1/extra/orders/{order_id}");
  });

  it("reads a blueprint the app module imports from the module that built it", async () => {
    expect(
      await servedPath(
        {
          "shared/__init__.py": "",
          "shared/blueprints.py": [
            "from flask import Blueprint",
            "",
            'api_bp = Blueprint("api", __name__, url_prefix="/api/v1")',
            "",
          ].join("\n"),
          "main.py": [
            "from flask import Flask",
            "from flask_restx import Api, Namespace",
            "",
            "from shared.blueprints import api_bp",
            "",
            "app = Flask(__name__)",
            "api = Api(api_bp)",
            'ns = Namespace("orders", path="/orders")',
            "",
            "",
            '@ns.route("/<int:order_id>")',
            "class OrderDetail:",
            "    def get(self, order_id):",
            "        return {}",
            "",
            "",
            "api.add_namespace(ns)",
            "app.register_blueprint(api_bp)",
            "",
          ].join("\n"),
        },
        "OrderDetail.get",
      ),
    ).toBe("/api/v1/orders/{order_id}");
  });
});

/** What the pack states beside the app's routes, each as `by methods path`, with `*` for every method and `any` for any path. */
async function besideOf(lines: readonly string[]): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flask-restx-beside-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "app.py"), [...lines, ""].join("\n"));
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [flaskRestxFramework()],
    workspaceRoot: dir,
  });
  const route = summaries.find(
    (summary) =>
      summary.identity.boundaryBinding?.recognition === "flask-restx",
  );
  const statement =
    route === undefined ? undefined : readServedBesideMetadata(route);
  return (statement?.entries ?? []).map(
    (entry) =>
      `${entry.by} ${entry.methods?.join(",") ?? "*"} ${entry.path ?? "any"}`,
  );
}

const ORDERS_API = [
  "from flask import Blueprint, Flask",
  "from flask_restx import Api, Namespace, Resource",
  "",
  "app = Flask(__name__)",
  'api_bp = Blueprint("api", __name__, url_prefix="/api")',
  "api = Api(api_bp, doc=False)",
  'ns = Namespace("orders", path="/orders")',
  "",
  '@ns.route("/<int:order_id>")',
  "class OrderDetail(Resource):",
  "    def get(self, order_id):",
  "        return {}",
  "",
  "api.add_namespace(ns)",
  "app.register_blueprint(api_bp)",
];

describe("what a flask-restx app serves beside its resources", () => {
  it("lists the static folder, Flask's own routes under where each blueprint is registered, and the Swagger document", async () => {
    const beside = await besideOf([
      ...ORDERS_API,
      'reports = Blueprint("reports", __name__)',
      'drafts = Blueprint("drafts", __name__, url_prefix="/drafts")',
      'app.register_blueprint(reports, url_prefix="/reports")',
      "",
      '@app.route("/health", methods=["GET", "POST"])',
      "def health():",
      "    return {}",
      "",
      '@reports.get("/<path:name>")',
      "def report(name):",
      "    return {}",
      "",
      '@drafts.route("/<int:draft_id>")',
      "def draft(draft_id):",
      "    return {}",
      "",
      'api.add_resource(OrderDetail, "/legacy/<int:order_id>")',
    ]);

    expect(beside).toEqual([
      "static GET,HEAD,OPTIONS /static/{path*}",
      "page GET,HEAD,OPTIONS /swagger.json",
      "page GET,HEAD,OPTIONS /api/swagger.json",
      "page GET,HEAD,OPTIONS /api/orders/swagger.json",
      "mount * /reports/{path*}",
      "unread GET,POST,HEAD,OPTIONS /health",
      "unread GET,HEAD,OPTIONS /reports/{name+}",
      "unread GET,HEAD,OPTIONS any",
      "unread * any",
    ]);
  });

  it("lists a resource added by a call on a namespace the API builds, and leaves out the call that builds it", async () => {
    const built = ORDERS_API.filter(
      (line) => line !== "api.add_namespace(ns)",
    ).map((line) =>
      line.startsWith("ns = ") ? 'ns = api.namespace("orders")' : line,
    );
    const unread = async (lines: readonly string[]): Promise<string[]> =>
      (await besideOf(lines)).filter((entry) => entry.startsWith("unread"));

    expect(await unread(built)).toEqual([]);
    expect(
      await unread([...built, 'ns.add_resource(OrderDetail, "/legacy")']),
    ).toEqual(["unread * any"]);
  });

  it("serves the static folder where its keywords put it, and nothing when it is None", async () => {
    const at = async (construction: string): Promise<string[]> =>
      (
        await besideOf(
          ORDERS_API.map((line) =>
            line === "app = Flask(__name__)" ? construction : line,
          ),
        )
      ).filter((entry) => entry.startsWith("static"));

    expect(
      await at(
        'app = Flask(__name__, static_folder="../web/dist", static_url_path="")',
      ),
    ).toEqual(["static GET,HEAD,OPTIONS /{path*}"]);
    expect(await at('app = Flask(__name__, static_folder="assets")')).toEqual([
      "static GET,HEAD,OPTIONS /assets/{path*}",
    ]);
    expect(await at("app = Flask(__name__, static_folder=None)")).toEqual([]);
    expect(await at("app = Flask(__name__, static_folder=FOLDER)")).toEqual([
      "static GET,HEAD,OPTIONS any",
    ]);
  });

  it("lists a hook or an error handler only when it may respond to a path no route serves", async () => {
    const beside = await besideOf([
      "from flask import request, send_file",
      ...ORDERS_API,
      "",
      "app.register_error_handler(404, lambda error: send_file('index.html'))",
      "app.register_error_handler(ValueError, lambda error: ({}, 400))",
      "",
      "@app.before_request",
      "def check_token():",
      '    if request.headers.get("x-block"):',
      '        return {"error": "blocked"}, 403',
      "    return None",
      "",
      "@app.errorhandler(404)",
      "def not_found(error):",
      '    return {"error": "not found"}, 404',
      "",
      "@app.errorhandler(500)",
      "def single_page(error):",
      '    return send_file("index.html")',
    ]);

    expect(
      beside.filter(
        (entry) => entry.startsWith("unread") || entry.startsWith("middleware"),
      ),
    ).toEqual(["unread * any", "middleware * any"]);
  });
});

/** How each way out of a GET on `/items/{item_id}` ends, when its body is these lines. */
async function endingsOf(
  body: readonly string[],
  namespace: readonly string[] = [
    'ns = Namespace("items", path="/items")',
    "api.add_namespace(ns)",
  ],
): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flask-restx-ending-"));
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "extensions.py"),
    [
      "from flask import Flask",
      "from flask_restx import Api",
      "app = Flask(__name__)",
      "api = Api(app)",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dir, "items.py"),
    [
      "import flask",
      "import flask_restx",
      "from flask import Response, jsonify, make_response, redirect",
      "from flask_restx import Namespace, Resource, abort",
      "from extensions import api",
      "",
      ...namespace,
      "",
      '@ns.route("/<string:item_id>")',
      "class Item(Resource):",
      "    def get(self, item_id):",
      ...body.map((line) => `        ${line}`),
      "",
    ].join("\n"),
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [flaskRestxFramework()],
    workspaceRoot: dir,
  });
  const get = summaries.find((one) => one.identity.name === "Item.get");
  return (get?.transitions ?? []).map(({ output }) =>
    output.type === "response"
      ? `response ${output.statusCode?.type === "literal" ? output.statusCode.value : "unread"}`
      : output.type,
  );
}

describe("a request abort ends", () => {
  it.each([
    ["ns.abort(404)", 404],
    ['ns.abort(404, "gone")', 404],
    ['api.abort(404, "gone")', 404],
    ['ns.abort(code=404, message="gone")', 404],
    ["ns.abort()", 500],
    ['abort(code=400, message="bad")', 400],
    ["flask_restx.abort(404)", 404],
    ["flask.abort(404)", 404],
  ])("responds with the status %s gives", async (call, status) => {
    expect(
      await endingsOf([`if item_id == "x":`, `    ${call}`, 'return {"a": 1}']),
    ).toEqual([`response ${status}`, "response 200"]);
  });

  it("reads the abort and the error handlers of a namespace the API builds", async () => {
    expect(
      await endingsOf(
        [
          'if item_id == "x":',
          "    ns.abort(404)",
          'if item_id == "y":',
          "    raise KeyError(item_id)",
          'return {"a": 1}',
        ],
        [
          'ns = api.namespace("items")',
          "",
          "@ns.errorhandler(KeyError)",
          "def lost(error):",
          '    return {"error": "lost"}, 410',
        ],
      ),
    ).toEqual(["response 404", "throw", "response 200", "response 410"]);
  });

  it("ends the request wherever in an expression a namespace's abort runs", async () => {
    expect(
      await endingsOf(['return {"found": True} if item_id else ns.abort(404)']),
    ).toContain("response 404");
  });

  it("leaves an abort method on any other object alone", async () => {
    expect(
      await endingsOf([
        "job = Job(item_id)",
        "job.abort(404)",
        'return {"a": 1}',
      ]),
    ).toEqual(["response 200"]);
  });
});

describe("the status of a response a resource builds", () => {
  it.each([
    ['return redirect("/x")', "302"],
    ['return redirect("/x", code=303)', "303"],
    ['return flask.redirect("/x", 301)', "301"],
    ['return Response("no", status=404)', "404"],
    ['return Response("no", 409)', "409"],
    ['return Response("yes")', "200"],
    ['return make_response({"a": 1}, 401)', "401"],
    ['return ({"a": 1}, 404)', "404"],
    ['return ({"a": 1}, 404, {"X-Total": "3"})', "404"],
    ['return {"a": 1}, {"X-Total": "3"}', "200"],
    ['return ({"a": 1}, 201) if item_id else ({"a": 2}, 200)', "unread"],
  ])("reads %s as %s", async (line, status) => {
    expect(await endingsOf([line])).toEqual([`response ${status}`]);
  });

  it.each([
    ['return Response("no", 404)', "404"],
    ['return make_response({"a": 1})', "200"],
    ['return redirect("/x")', "302"],
    ['return {"a": 1}, 404', "404"],
    ['return {"a": 1}, chosen()', "unread"],
  ])(
    "doesn't change what a plain return beside %s sends",
    async (line, status) => {
      for (const plain of [
        'return {"a": 1}',
        "return None",
        "print(item_id)",
      ]) {
        expect(
          await endingsOf(['if item_id == "x":', `    ${line}`, plain]),
          plain,
        ).toEqual([`response ${status}`, "response 200"]);
      }
    },
  );
});

describe("a response make_response builds", () => {
  it("sends the status make_response is given, or the one set on it before it's returned", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flask-restx-status-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "app.py"),
      [
        "from flask import Flask, jsonify, make_response",
        "from flask_restx import Api, Namespace, Resource",
        "",
        "app = Flask(__name__)",
        "api = Api(app)",
        'ns = Namespace("items", path="/items")',
        "api.add_namespace(ns)",
        "",
        '@ns.route("/<string:item_id>")',
        "class Item(Resource):",
        "    def get(self, item_id):",
        '        resp = make_response(jsonify({"id": item_id}))',
        '        if item_id == "x":',
        "            resp.status_code = 404",
        "        return resp",
        "",
        "    def post(self, item_id):",
        '        return make_response(jsonify({"id": item_id}), 201)',
        "",
        "    def put(self, item_id):",
        '        resp = make_response(jsonify({"id": item_id}))',
        "        resp.status = 202",
        "        return resp",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [flaskRestxFramework()],
      workspaceRoot: dir,
    });
    const statuses = Object.fromEntries(
      summaries.flatMap((summary) => {
        const semantics = summary.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [
              [
                semantics.method,
                summary.transitions.flatMap((t) =>
                  t.output.type === "response" &&
                  t.output.statusCode?.type === "literal"
                    ? [t.output.statusCode.value]
                    : [],
                ),
              ],
            ]
          : [];
      }),
    );
    expect(statuses).toEqual({ GET: [404, 200], POST: [201], PUT: [202] });
  });

  it("serves inherited verb methods on an empty resource subclass across files", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flask-restx-inherit-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "base.py"),
      [
        "from flask_restx import Resource",
        "",
        "class ItemsView(Resource):",
        "    def get(self):",
        '        return {"items": []}, 200',
        "",
        "    def post(self):",
        '        return {"created": True}, 201',
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "app.py"),
      [
        "from flask import Flask",
        "from flask_restx import Api, Namespace",
        "from base import ItemsView",
        "",
        "app = Flask(__name__)",
        "api = Api(app)",
        'ns = Namespace("store", path="/store")',
        "api.add_namespace(ns)",
        "",
        '@ns.route("/pens")',
        "class PensView(ItemsView):",
        "    pass",
        "",
        '@ns.route("/books")',
        "class BooksView(ItemsView):",
        "    def post(self):",
        '        return {"created": "book"}, 202',
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [flaskRestxFramework()],
      workspaceRoot: dir,
    });
    const routes = summaries
      .flatMap((summary) => {
        const semantics = summary.identity.boundaryBinding?.semantics;
        if (semantics?.name !== "rest") {
          return [];
        }
        const statuses = summary.transitions.flatMap((t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? [t.output.statusCode.value]
            : [],
        );
        return [
          {
            name: summary.identity.name,
            file: summary.location.file,
            method: semantics.method,
            path: semantics.path,
            statuses,
          },
        ];
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(routes).toEqual([
      {
        name: "BooksView.get",
        file: "base.py",
        method: "GET",
        path: "/store/books",
        statuses: [200],
      },
      {
        name: "BooksView.post",
        file: "app.py",
        method: "POST",
        path: "/store/books",
        statuses: [202],
      },
      {
        name: "PensView.get",
        file: "base.py",
        method: "GET",
        path: "/store/pens",
        statuses: [200],
      },
      {
        name: "PensView.post",
        file: "base.py",
        method: "POST",
        path: "/store/pens",
        statuses: [201],
      },
    ]);
  });
});
