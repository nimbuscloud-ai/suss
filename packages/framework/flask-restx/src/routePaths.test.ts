// routePaths.test.ts: where flask-restx serves a route, for each way an app
// writes the prefixes in front of it. The expected paths are the ones Flask
// and flask-restx 1.3.0 put together.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";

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

/** Each route's path, or why it has none. */
async function pathsOf(source: string): Promise<string[]> {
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
  return summaries.filter((one) => one.kind === "handler").map(pathOf);
}

function pathOf(summary: BehavioralSummary): string {
  const semantics = summary.identity.boundaryBinding?.semantics;
  const route = semantics?.name === "rest" ? semantics.path : null;
  return route ?? summary.gaps.map((gap) => gap.description).join(" ");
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
