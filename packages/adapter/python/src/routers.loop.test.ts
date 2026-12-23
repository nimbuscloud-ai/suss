import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { flaskRestxTestPattern } from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./index.js";

import type { PythonPack } from "./pack.js";

/**
 * A flask-restx shaped pack, written here rather than imported, because an
 * adapter does not depend on a pack.
 */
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

/** A project on disk, since a loop over a call is settled across files. */
async function pathsOf(files: Record<string, string>): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [flaskRestxLike],
    roots: [dir],
    workspaceRoot: dir,
  });
  return summaries
    .map((summary) => summary.identity.boundaryBinding?.semantics)
    .map((semantics) =>
      semantics !== undefined && semantics.name === "rest"
        ? semantics.path
        : null,
    )
    .filter((servedPath): servedPath is string => servedPath !== null);
}

const ordersModule = [
  "from flask_restx import Namespace, Resource",
  "",
  'ns = Namespace("orders", path="/orders")',
  "",
  "",
  '@ns.route("/<int:order_id>")',
  "class OrderDetail(Resource):",
  "    def get(self, order_id):",
  "        pass",
  "",
].join("\n");

describe("a loop over a call that registers routers", () => {
  it("follows the call to the list it returns and composes each path", async () => {
    expect(
      await pathsOf({
        "endpoint/__init__.py": "",
        "endpoint/orders.py": ordersModule,
        "loader.py": [
          "from endpoint.orders import ns as orders_ns",
          "",
          "",
          "def all_namespaces():",
          "    return [orders_ns]",
          "",
        ].join("\n"),
        "app.py": [
          "from flask import Blueprint",
          "from flask_restx import Api",
          "",
          "from loader import all_namespaces",
          "",
          'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
          "api = Api(bp)",
          "",
          "for namespace in all_namespaces():",
          "    api.add_namespace(namespace)",
          "",
        ].join("\n"),
      }),
    ).toEqual(["/api/v1/orders/{order_id}"]);
  });

  it("keeps its abstention when the call returns something it cannot follow", async () => {
    expect(
      await pathsOf({
        "endpoint/__init__.py": "",
        "endpoint/orders.py": ordersModule,
        "loader.py": [
          "def all_namespaces():",
          "    return discover()",
          "",
        ].join("\n"),
        "app.py": [
          "from flask import Blueprint",
          "from flask_restx import Api",
          "",
          "from loader import all_namespaces",
          "",
          'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
          "api = Api(bp)",
          "",
          "for namespace in all_namespaces():",
          "    api.add_namespace(namespace)",
          "",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("keeps its abstention when the returned list has something that is not a router", async () => {
    expect(
      await pathsOf({
        "endpoint/__init__.py": "",
        "endpoint/orders.py": ordersModule,
        "loader.py": [
          "from endpoint.orders import ns as orders_ns",
          "",
          "",
          "def all_namespaces():",
          "    return [orders_ns, something_else]",
          "",
        ].join("\n"),
        "app.py": [
          "from flask import Blueprint",
          "from flask_restx import Api",
          "",
          "from loader import all_namespaces",
          "",
          'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
          "api = Api(bp)",
          "",
          "for namespace in all_namespaces():",
          "    api.add_namespace(namespace)",
          "",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("gives each of two loops over one name in a function its own list", async () => {
    const paths = await pathsOf({
      "endpoint/__init__.py": "",
      "endpoint/orders.py": ordersModule,
      "endpoint/invoices.py": [
        "from flask_restx import Namespace, Resource",
        "",
        'ns = Namespace("invoices", path="/invoices")',
        "",
        "",
        '@ns.route("/<int:invoice_id>")',
        "class InvoiceDetail(Resource):",
        "    def get(self, invoice_id):",
        "        pass",
        "",
      ].join("\n"),
      "app.py": [
        "from flask import Blueprint",
        "from flask_restx import Api",
        "",
        "from endpoint.invoices import ns as invoices_ns",
        "from endpoint.orders import ns as orders_ns",
        "",
        'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
        "api = Api(bp)",
        "",
        "",
        "def register():",
        "    for namespace in [orders_ns]:",
        "        api.add_namespace(namespace)",
        "    for namespace in [invoices_ns]:",
        "        api.add_namespace(namespace)",
        "",
        "",
        "register()",
        "",
      ].join("\n"),
    });
    expect(paths.sort()).toEqual([
      "/api/v1/invoices/{invoice_id}",
      "/api/v1/orders/{order_id}",
    ]);
  });

  it("points at the loop whose list it cannot mount", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-"));
    tempDirs.push(dir);
    const files: Record<string, string> = {
      "endpoint/__init__.py": "",
      "endpoint/orders.py": ordersModule,
      "loader.py": [
        "from endpoint.orders import ns as orders_ns",
        "",
        "",
        "def all_namespaces():",
        "    return [orders_ns, something_else]",
        "",
      ].join("\n"),
      "app.py": [
        "from flask import Blueprint",
        "from flask_restx import Api",
        "",
        "from loader import all_namespaces",
        "",
        'bp = Blueprint("api", __name__, url_prefix="/api/v1")',
        "api = Api(bp)",
        "",
        "for namespace in all_namespaces():",
        "    api.add_namespace(namespace)",
        "",
      ].join("\n"),
    };
    for (const [name, source] of Object.entries(files)) {
      const full = path.join(dir, name);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, source);
    }
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      packs: [flaskRestxLike],
      roots: [dir],
      projectRoot: dir,
    });

    const gap = (summaries[0]?.gaps ?? [])
      .map((entry) => entry.description)
      .join(" ");
    expect(gap).toContain(
      "is not mounted by name in the files read, and a loop at app.py:9 mounts routers read out of a call this reading does not follow",
    );
  });
});
