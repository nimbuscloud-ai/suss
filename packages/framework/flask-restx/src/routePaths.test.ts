// routePaths.test.ts: where flask-restx serves a route, for each way an app
// writes the prefixes in front of it. The expected paths are the ones Flask
// and flask-restx 1.3.0 put together.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readHttpMetadata } from "@suss/behavioral-ir";

import { flaskRestxFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const HEAD = `
from flask import Blueprint, Flask
from flask_restx import Api, Namespace, Resource
from settings import load

app = Flask(__name__)
`;

const listedOn = (router: string): string => `
@${router}.route("/list")
class Listed(Resource):
    def get(self):
        return []
`;

const BLUEPRINT = `
bp = Blueprint("api", __name__, url_prefix="/own")
api = Api(bp, prefix="/v1")
`;

/** Each route's path, with ", in doubt" after one suss isn't sure of, or why it has none. */
async function pathsOf(source: string): Promise<string[]> {
  return (await routesOf(source)).map(pathOf);
}

async function routesOf(source: string): Promise<BehavioralSummary[]> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-restx-paths-")),
  );
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "main.py"), HEAD + source);
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(root),
    packs: [flaskRestxFramework()],
    roots: [root],
    cacheDir: null,
  });
  return summaries.filter((one) => one.kind === "handler");
}

function pathOf(summary: BehavioralSummary): string {
  const semantics = summary.identity.boundaryBinding?.semantics;
  const route = semantics?.name === "rest" ? semantics.path : null;
  if (route === null) {
    return summary.gaps.map((gap) => gap.description).join(" ");
  }
  const doubted = readHttpMetadata(summary)?.pathUncertain === true;
  return doubted ? `${route}, in doubt` : route;
}

describe("the path flask-restx serves a namespace's route at", () => {
  const added = (namespace: string, mount: string): string =>
    `api = Api(app)\nns = ${namespace}\n${mount}\n${listedOn("ns")}`;
  const PLAIN = "api.add_namespace(ns)";

  it.each([
    ["the path it states", `Namespace("orders", path="/o")`, PLAIN, "/o/list"],
    [
      "the path it states by position",
      `Namespace("orders", "Orders", "/o")`,
      PLAIN,
      "/o/list",
    ],
    ["its name", `Namespace("orders")`, PLAIN, "/orders/list"],
    [
      "its name, given by keyword",
      `Namespace(name="orders")`,
      PLAIN,
      "/orders/list",
    ],
    [
      "its name, when the path is empty",
      `Namespace("orders", path="")`,
      PLAIN,
      "/orders/list",
    ],
    ["nothing, for a slash", `Namespace("orders", path="/")`, PLAIN, "/list"],
    [
      "the path it is added with",
      `Namespace("orders", path="/o")`,
      `api.add_namespace(ns, path="/over")`,
      "/over/list",
    ],
    [
      "the path it is added with by position",
      `Namespace("orders")`,
      `api.add_namespace(ns, "/over")`,
      "/over/list",
    ],
    [
      "the path it is added with, when its own can't be read",
      `Namespace("orders", path=load())`,
      `api.add_namespace(ns, "/over")`,
      "/over/list",
    ],
    [
      "its own path, when it is added with None",
      `Namespace("orders", path="/o")`,
      "api.add_namespace(ns, path=None)",
      "/o/list",
    ],
    [
      "its own path, when it is added with an empty one",
      `Namespace("orders", path="/o")`,
      `api.add_namespace(ns, path="")`,
      "/o/list",
    ],
    [
      "its name, when the API builds it",
      `api.namespace("orders", description="Orders")`,
      "",
      "/orders/list",
    ],
    [
      "the path it states, when the API builds it",
      `api.namespace("orders", path="/o")`,
      "",
      "/o/list",
    ],
  ])("starts with %s", async (_what, namespace, mount, expected) => {
    expect(await pathsOf(added(namespace, mount))).toEqual([expected]);
  });

  it("is under each API the namespace is added to", async () => {
    expect(
      await pathsOf(`
one = Api(app, prefix="/one")
two = Api(app, prefix="/two")
ns = Namespace("orders")
one.add_namespace(ns)
two.add_namespace(ns, "/other")
${listedOn("ns")}`),
    ).toEqual(["/one/orders/list", "/two/other/list"]);
  });
});

describe("the path flask-restx serves an API's route at", () => {
  it.each([
    ["the blueprint's own prefix", "app.register_blueprint(bp)", "/own"],
    [
      "the prefix the blueprint is registered with",
      `app.register_blueprint(bp, url_prefix="/over")`,
      "/over",
    ],
    [
      "no prefix, when the registration states an empty one",
      `app.register_blueprint(blueprint=bp, url_prefix="")`,
      "",
    ],
    [
      "the blueprint's own prefix, when the registration says None",
      "app.register_blueprint(bp, url_prefix=None)",
      "/own",
    ],
    ["the blueprint's own prefix, when nothing registers it", "", "/own"],
  ])("starts with %s", async (_what, registration, prefix) => {
    expect(
      await pathsOf(`${BLUEPRINT}${registration}\n${listedOn("api")}`),
    ).toEqual([`${prefix}/v1/list`]);
  });

  it.each([
    ["by position", `api = Api(bp, prefix="/v1")`],
    ["by keyword", `api = Api(app=bp, prefix="/v1")`],
    ["later", `api = Api(prefix="/v1")\napi.init_app(bp)`],
    ["later by keyword", `api = Api(prefix="/v1")\napi.init_app(app=bp)`],
  ])(
    "starts with the prefix of a blueprint it is handed %s",
    async (_how, api) => {
      expect(
        await pathsOf(`
bp = Blueprint("api", __name__, url_prefix="/own")
${api}
app.register_blueprint(bp)
${listedOn("api")}`),
      ).toEqual(["/own/v1/list"]);
    },
  );

  it("starts with a blueprint's prefix stated by position", async () => {
    expect(
      await pathsOf(`
bp = Blueprint("api", __name__, None, None, None, "/own")
api = Api(bp)
${listedOn("api")}`),
    ).toEqual(["/own/list"]);
  });
});

describe("a route below a prefix suss can't read", () => {
  const OWN = `bp = Blueprint("api", __name__, url_prefix="/own")`;

  it.each([
    [
      "the registration's",
      `${BLUEPRINT}app.register_blueprint(bp, url_prefix=load())`,
      "/own/v1/list",
    ],
    [
      "the blueprint's",
      `bp = Blueprint("api", __name__, url_prefix=load())\napi = Api(bp, prefix="/v1")`,
      "/v1/list",
    ],
    ["the API's", `${OWN}\napi = Api(bp, prefix=load())`, "/own/list"],
    [
      "that of whatever a call returns",
      `api = Api(load(), prefix="/v1")`,
      "/v1/list",
    ],
    [
      "that of an app a function is handed",
      `api = Api(prefix="/v1")\ndef setup(app):\n    api.init_app(app)\n`,
      "/v1/list",
    ],
  ])("keeps the rest of its path, for %s", async (_whose, api, expected) => {
    expect(await pathsOf(`${api}\n${listedOn("api")}`)).toEqual([
      `${expected}, in doubt`,
    ]);
  });

  it.each([
    [
      "the path the namespace is added with",
      `ns = Namespace("orders", path="/o")\napi.add_namespace(ns, path=load())`,
      "/o/list",
    ],
    [
      "the namespace's path",
      `ns = Namespace("orders", path=load())\napi.add_namespace(ns)`,
      "/list",
    ],
    [
      "the namespace's name",
      "ns = Namespace(load())\napi.add_namespace(ns)",
      "/list",
    ],
  ])("keeps the rest of its path, for %s", async (_whose, ns, expected) => {
    expect(await pathsOf(`api = Api(app)\n${ns}\n${listedOn("ns")}`)).toEqual([
      `${expected}, in doubt`,
    ]);
  });

  it.each([
    [
      "the API's prefix and the route's path, below a registration",
      `${BLUEPRINT}app.register_blueprint(bp, url_prefix=load())\n${listedOn("api")}`,
      "/{path*}/v1/list",
    ],
    [
      "the route's path, below the API's prefix",
      `${OWN}\napi = Api(bp, prefix=load())\n${listedOn("api")}`,
      "/{path*}/list",
    ],
    [
      "the route's path, below a path that replaces the namespace's",
      `api = Api(app)\nns = Namespace("orders", path="/o")\napi.add_namespace(ns, path=load())\n${listedOn("ns")}`,
      "/{path*}/list",
    ],
    [
      "the namespace's path and the route's, below the API's prefix",
      `api = Api(app, prefix=load())\nns = Namespace("orders")\napi.add_namespace(ns)\n${listedOn("ns").replace("/list", "/<int:order_id>")}`,
      "/{path*}/orders/{order_id}",
    ],
    [
      "nothing, for a path that goes on with the last part of the prefix",
      `api = Api(app)\nns = Namespace("orders", path=load())\napi.add_namespace(ns)\n${listedOn("ns").replace("/list", "list")}`,
      "/{path*}/",
    ],
  ])("surely ends in %s", async (_what, source, end) => {
    const [route] = await routesOf(source);
    expect(readHttpMetadata(route)?.unreadPath?.fits).toEqual([end]);
  });

  it("says why at low confidence", async () => {
    const [route] = await routesOf(
      `api = Api(app)\nns = Namespace("orders", path=load())\napi.add_namespace(ns)\n${listedOn("ns")}`,
    );
    expect(route?.confidence).toMatchObject({
      level: "low",
      reason:
        "The router this route is declared on declares a prefix that is not a string literal, so the path here may be missing a prefix or have the wrong one",
    });
  });

  it.each([
    ["one parameter", `"/<int:order_id>"`, "/{order_id}"],
    ["nothing", `""`, "/"],
  ])("has no path when the rest is %s", async (_what, own, rest) => {
    const [said] = await pathsOf(`
api = Api(app)
ns = Namespace("orders", path=load())
api.add_namespace(ns)

@ns.route(${own})
class One(Resource):
    def get(self, **kwargs):
        return []
`);
    expect(said).toContain("declares a prefix that is not a string literal");
    expect(said).toContain(`The part suss read is \`${rest}\``);
  });

  it("has a certain path where the namespace is added with a path that reads", async () => {
    expect(
      await pathsOf(`
one = Api(app, prefix="/one")
two = Api(app, prefix=load())
ns = Namespace("orders")
one.add_namespace(ns)
two.add_namespace(ns, "/other")
${listedOn("ns")}`),
    ).toEqual(["/one/orders/list", "/other/list, in doubt"]);
  });

  it.each([
    [
      "a blueprint inside another",
      `outer = Blueprint("outer", __name__, url_prefix="/outer")\n${BLUEPRINT}outer.register_blueprint(bp)\napp.register_blueprint(outer)`,
      "is built from one registered inside another",
    ],
    [
      "a blueprint registered twice",
      `${BLUEPRINT}app.register_blueprint(bp)\napp.register_blueprint(bp, url_prefix="/admin", name="admin")`,
      "is built from one registered more than once",
    ],
    [
      "two blueprints",
      `other = Blueprint("other", __name__)\n${BLUEPRINT}api.init_app(other)`,
      "is built from more than one candidate",
    ],
  ])("has no path on an API built on %s", async (_what, api, reason) => {
    const [path] = await pathsOf(`${api}\n${listedOn("api")}`);
    expect(path).toContain(reason);
  });

  it("has no path when nothing adds its namespace", async () => {
    const [path] = await pathsOf(
      `api = Api(app)\nns = Namespace("orders", path=load())\n${listedOn("ns")}`,
    );
    expect(path).toContain("is never mounted");
  });
});
