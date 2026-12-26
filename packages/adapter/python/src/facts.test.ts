import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { emitModuleImportFacts } from "./facts.js";
import { parsePython } from "./parser.js";
import { bindModule } from "./scope.js";
import { emitStarImportFacts } from "./starImports.js";

describe("emitModuleImportFacts", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-facts-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function write(relPath: string, content = ""): string {
    const full = path.join(tmpDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  }

  it("records a resolved absolute import with its resolved file", async () => {
    write("root/myapp/wrappers/restx.py");
    const importingFile = write(
      "root/myapp/routes/todos.py",
      "from myapp.wrappers.restx import route\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "root")],
    });

    const resolvedFile = path.join(tmpDir, "root/myapp/wrappers/restx.py");
    expect(db.facts("importsModule")).toEqual([
      [importingFile, "myapp.wrappers.restx"],
    ]);
    expect(db.facts("importsFile")).toEqual([[importingFile, resolvedFile]]);
    // Under the file, so the shared rules follow the name into it, and
    // under the module as written, so a pack's module matches it too.
    expect(db.facts("imports")).toEqual([
      [`${importingFile}#route`, resolvedFile, "route"],
      [`${importingFile}#route`, "myapp.wrappers.restx", "route"],
    ]);
  });

  it("records a wildcard import as forwarding every name the module declares", async () => {
    write("root/myapp/models/group.py", "class Group: ...\n");
    const initFile = write(
      "root/myapp/models/__init__.py",
      "from .group import *\nfrom fastapi import *\n",
    );
    const tree = await parsePython(fs.readFileSync(initFile, "utf8"));

    const db = new Database();
    const module = bindModule(tree.rootNode);
    const options = { roots: [path.join(tmpDir, "root")] };
    emitModuleImportFacts(db, initFile, module, options);
    emitStarImportFacts(db, [{ file: initFile, module }], options);

    const group = path.join(tmpDir, "root/myapp/models/group.py");
    expect(db.facts("reExportsAll")).toEqual([[initFile, group]]);
    expect(db.facts("importsFile")).toEqual([[initFile, group]]);
    expect(db.facts("importsModule")).toEqual([
      [initFile, ".group"],
      [initFile, "fastapi"],
    ]);
  });

  it("records an import written inside a function, which Python code uses to break a cycle", async () => {
    write("root/myapp/wrappers/restx.py");
    const importingFile = write(
      "root/myapp/routes/todos.py",
      "def load():\n    from myapp.wrappers.restx import route\n    return route\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "root")],
    });

    expect(db.facts("imports")).toEqual([
      [
        `${importingFile}#route`,
        path.join(tmpDir, "root/myapp/wrappers/restx.py"),
        "route",
      ],
      [`${importingFile}#route`, "myapp.wrappers.restx", "route"],
    ]);
  });

  it("records a plain import as the whole module", async () => {
    const importingFile = write(
      "root/myapp/routes/todos.py",
      "import fastapi\nimport sqlalchemy.orm\nimport a.b as ab\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "root")],
    });

    // `import sqlalchemy.orm` binds the package `sqlalchemy`, so a
    // member off it is not one of `sqlalchemy.orm`'s.
    expect(db.facts("imports")).toEqual([
      [`${importingFile}#fastapi`, "fastapi", "*"],
      [`${importingFile}#sqlalchemy`, "sqlalchemy.orm", "sqlalchemy"],
      [`${importingFile}#ab`, "a.b", "*"],
    ]);
  });

  it("records a submodule imported by name as that module imported whole", async () => {
    write("root/shop/__init__.py");
    write("root/shop/orders.py", "router = None\n");
    const importingFile = write(
      "root/shop/main.py",
      "from shop import orders\nfrom . import orders as same\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));

    const db = new Database();
    emitModuleImportFacts(db, importingFile, bindModule(tree.rootNode), {
      roots: [path.join(tmpDir, "root")],
    });

    const pkg = path.join(tmpDir, "root/shop/__init__.py");
    const orders = path.join(tmpDir, "root/shop/orders.py");
    expect(db.facts("importsFile")).toEqual([
      [importingFile, pkg],
      [importingFile, orders],
    ]);
    // The package's own name `orders` stays stated beside the module,
    // since Python reads the package's name first when it has one.
    expect(db.facts("imports")).toEqual([
      [`${importingFile}#orders`, pkg, "orders"],
      [`${importingFile}#orders`, "shop", "orders"],
      [`${importingFile}#orders`, orders, "*"],
      [`${importingFile}#same`, pkg, "orders"],
      [`${importingFile}#same`, ".", "orders"],
      [`${importingFile}#same`, orders, "*"],
    ]);
  });

  it("records no module for a name imported from a package that has no submodule of that name", async () => {
    write("root/shop/__init__.py", "router = None\n");
    const importingFile = write(
      "root/shop/main.py",
      "from shop import router\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));

    const db = new Database();
    emitModuleImportFacts(db, importingFile, bindModule(tree.rootNode), {
      roots: [path.join(tmpDir, "root")],
    });

    const pkg = path.join(tmpDir, "root/shop/__init__.py");
    expect(db.facts("importsFile")).toEqual([[importingFile, pkg]]);
    expect(db.facts("imports")).toEqual([
      [`${importingFile}#router`, pkg, "router"],
      [`${importingFile}#router`, "shop", "router"],
    ]);
  });

  it("records an external import with no resolved-file fact", async () => {
    const importingFile = write(
      "root/myapp/routes/todos.py",
      "from flask_restx import Namespace\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "root")],
    });

    expect(db.facts("importsModule")).toEqual([[importingFile, "flask_restx"]]);
    expect(db.facts("importsFile")).toEqual([]);
    expect(db.facts("imports")).toEqual([
      [`${importingFile}#Namespace`, "flask_restx", "Namespace"],
    ]);
  });

  it("records no file for an import that more than one root could mean", async () => {
    write("src/myapp/models.py");
    write("vendor/myapp/models.py");
    const importingFile = write(
      "app/main.py",
      "from myapp.models import Thing\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "src"), path.join(tmpDir, "vendor")],
    });

    expect(db.facts("importsModule")).toEqual([
      [importingFile, "myapp.models"],
    ]);
    expect(db.facts("importsFile")).toEqual([]);
  });

  it("records a relative import with its dots preserved in the fact", async () => {
    write("myapp/routes/wrapper.py");
    const importingFile = write(
      "myapp/routes/todos.py",
      "from .wrapper import route\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, { roots: [tmpDir] });

    expect(db.facts("importsModule")).toEqual([[importingFile, ".wrapper"]]);
    expect(db.facts("importsFile")).toEqual([
      [importingFile, path.join(tmpDir, "myapp/routes/wrapper.py")],
    ]);
  });

  it("records no file for a relative import when no configured root covers the importing file", async () => {
    write("myapp/routes/wrapper.py");
    const importingFile = write(
      "myapp/routes/todos.py",
      "from .wrapper import route\n",
    );
    const tree = await parsePython(fs.readFileSync(importingFile, "utf8"));
    const module = bindModule(tree.rootNode);

    const db = new Database();
    emitModuleImportFacts(db, importingFile, module, {
      roots: [path.join(tmpDir, "unrelated")],
    });

    expect(db.facts("importsModule")).toEqual([[importingFile, ".wrapper"]]);
    expect(db.facts("importsFile")).toEqual([]);
  });
});
