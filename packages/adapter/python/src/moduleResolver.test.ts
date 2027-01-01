import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  dottedModuleOf,
  resolveAbsoluteModule,
  resolveModule,
  resolveRelativeModule,
} from "./moduleResolver.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-resolver-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, content = ""): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe("resolveAbsoluteModule", () => {
  it("resolves a dotted module to a plain .py file under one root", () => {
    write("root/myapp/wrappers/restx.py");
    const result = resolveAbsoluteModule("myapp.wrappers.restx", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "root/myapp/wrappers/restx.py"),
    });
  });

  it("resolves a dotted module to a package's __init__.py", () => {
    write("root/myapp/wrappers/__init__.py");
    const result = resolveAbsoluteModule("myapp.wrappers", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "root/myapp/wrappers/__init__.py"),
    });
  });

  it("abstains as external when no configured root names the module", () => {
    const result = resolveAbsoluteModule("flask_restx", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result).toEqual({ status: "unresolved", reason: "external" });
  });

  it("abstains as ambiguous when more than one root names the module", () => {
    write("src/myapp/models.py");
    write("vendor/myapp/models.py");
    const result = resolveAbsoluteModule("myapp.models", {
      roots: [path.join(tmpDir, "src"), path.join(tmpDir, "vendor")],
    });
    expect(result).toEqual({ status: "unresolved", reason: "ambiguous" });
  });

  it("does not treat the same module found via two candidate forms under one root as ambiguous", () => {
    write("root/myapp/wrappers/restx.py");
    const result = resolveAbsoluteModule("myapp.wrappers.restx", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result.status).toBe("resolved");
  });
});

describe("resolveRelativeModule", () => {
  it("resolves a level-1 import against the importing file's own directory", () => {
    write("myapp/routes/wrapper.py");
    write("myapp/routes/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "myapp/routes/todos.py"),
      { module: "wrapper", relativeLevel: 1 },
      { roots: [tmpDir] },
    );
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "myapp/routes/wrapper.py"),
    });
  });

  it("resolves a bare `from . import x` to the containing package's __init__.py", () => {
    write("myapp/routes/__init__.py");
    write("myapp/routes/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "myapp/routes/todos.py"),
      { module: "", relativeLevel: 1 },
      { roots: [tmpDir] },
    );
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "myapp/routes/__init__.py"),
    });
  });

  it("resolves a level-2 import one directory further up", () => {
    write("myapp/shared.py");
    write("myapp/routes/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "myapp/routes/todos.py"),
      { module: "shared", relativeLevel: 2 },
      { roots: [tmpDir] },
    );
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "myapp/shared.py"),
    });
  });

  it("abstains as external when the relative target doesn't exist", () => {
    write("myapp/routes/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "myapp/routes/todos.py"),
      { module: "missing", relativeLevel: 1 },
      { roots: [tmpDir] },
    );
    expect(result).toEqual({ status: "unresolved", reason: "external" });
  });

  it("resolves when the walk lands exactly on a configured root (inclusive boundary)", () => {
    write("proj/__init__.py");
    write("proj/myapp/routes/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "proj/myapp/routes/todos.py"),
      { module: "", relativeLevel: 3 },
      { roots: [path.join(tmpDir, "proj")] },
    );
    expect(result).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "proj/__init__.py"),
    });
  });

  it("abstains rather than answering with a file outside every configured root, on a too-deep relative import", () => {
    const root = path.join(tmpDir, "proj");
    write("proj/myapp/routes/todos.py");
    write("sibling.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "proj/myapp/routes/todos.py"),
      { module: "sibling", relativeLevel: 4 },
      { roots: [root] },
    );
    expect(result).toEqual({ status: "unresolved", reason: "outsideRoots" });
  });

  it("abstains immediately when the importing file itself is outside every configured root", () => {
    write("outside/todos.py");
    const result = resolveRelativeModule(
      path.join(tmpDir, "outside/todos.py"),
      { module: "wrapper", relativeLevel: 1 },
      { roots: [path.join(tmpDir, "proj")] },
    );
    expect(result).toEqual({ status: "unresolved", reason: "outsideRoots" });
  });
});

describe("resolveModule", () => {
  it("dispatches to the relative resolver when the spec carries dots", () => {
    write("myapp/routes/wrapper.py");
    write("myapp/routes/todos.py");
    const result = resolveModule(
      path.join(tmpDir, "myapp/routes/todos.py"),
      { module: "wrapper", relativeLevel: 1 },
      { roots: [tmpDir] },
    );
    expect(result.status).toBe("resolved");
  });

  it("dispatches to the absolute resolver when the spec has no dots", () => {
    write("root/flask_restx.py");
    const result = resolveModule(
      path.join(tmpDir, "anywhere.py"),
      { module: "flask_restx", relativeLevel: 0 },
      { roots: [path.join(tmpDir, "root")] },
    );
    expect(result.status).toBe("resolved");
  });

  it("falls back to a sibling module beside the importing file in a non-package directory", () => {
    write("src/app.py");
    write("src/helpers.py");
    write("src/sub/util.py");
    expect(
      resolveModule(
        path.join(tmpDir, "src/app.py"),
        { module: "helpers", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "src/helpers.py"),
    });
    expect(
      resolveModule(
        path.join(tmpDir, "src/app.py"),
        { module: "sub.util", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "src/sub/util.py"),
    });
  });

  it("prefers a configured root over a sibling file and preserves root ambiguity", () => {
    write("helpers.py");
    write("src/app.py");
    write("src/helpers.py");
    expect(
      resolveModule(
        path.join(tmpDir, "src/app.py"),
        { module: "helpers", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({
      status: "resolved",
      file: path.join(tmpDir, "helpers.py"),
    });

    write("a/dup.py");
    write("b/dup.py");
    write("a/sub/caller.py");
    write("a/sub/dup.py");
    expect(
      resolveModule(
        path.join(tmpDir, "a/sub/caller.py"),
        { module: "dup", relativeLevel: 0 },
        { roots: [path.join(tmpDir, "a"), path.join(tmpDir, "b")] },
      ),
    ).toEqual({ status: "unresolved", reason: "ambiguous" });
  });

  it("does not fall back to a sibling inside a package directory, outside roots, or for an empty/missing name", () => {
    write("pkg/__init__.py");
    write("pkg/app.py");
    write("pkg/json.py");
    write("pkg/helper.py");
    expect(
      resolveModule(
        path.join(tmpDir, "pkg/app.py"),
        { module: "json", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({ status: "unresolved", reason: "external" });
    expect(
      resolveModule(
        path.join(tmpDir, "pkg/app.py"),
        { module: "helper", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({ status: "unresolved", reason: "external" });

    write("outside/app.py");
    write("outside/helper.py");
    expect(
      resolveModule(
        path.join(tmpDir, "outside/app.py"),
        { module: "helper", relativeLevel: 0 },
        { roots: [path.join(tmpDir, "proj")] },
      ),
    ).toEqual({ status: "unresolved", reason: "external" });

    write("src/app.py");
    expect(
      resolveModule(
        path.join(tmpDir, "src/app.py"),
        { module: "", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({ status: "unresolved", reason: "external" });
    expect(
      resolveModule(
        path.join(tmpDir, "src/app.py"),
        { module: "nonexistent", relativeLevel: 0 },
        { roots: [tmpDir] },
      ),
    ).toEqual({ status: "unresolved", reason: "external" });
  });
});

describe("dottedModuleOf", () => {
  it("names a module by its path under the root, and a package by its directory", () => {
    write("root/proj/tasks.py");
    write("root/proj/__init__.py");
    const roots = [path.join(tmpDir, "root")];
    expect(
      dottedModuleOf(path.join(tmpDir, "root/proj/tasks.py"), { roots }),
    ).toBe("proj.tasks");
    expect(
      dottedModuleOf(path.join(tmpDir, "root/proj/__init__.py"), { roots }),
    ).toBe("proj");
  });

  it("uses the deepest root, since a declared source directory is inside the project", () => {
    write("src/proj/tasks.py");
    const roots = [tmpDir, path.join(tmpDir, "src")];
    expect(
      dottedModuleOf(path.join(tmpDir, "src/proj/tasks.py"), { roots }),
    ).toBe("proj.tasks");
  });

  it("gives nothing when the name would import some other file", () => {
    write("a/proj/tasks.py");
    write("b/proj/tasks.py");
    const roots = [path.join(tmpDir, "a"), path.join(tmpDir, "b")];
    expect(
      dottedModuleOf(path.join(tmpDir, "a/proj/tasks.py"), { roots }),
    ).toBeNull();
  });

  it("gives nothing for a file outside every root, or one that is not a module", () => {
    write("root/notes.txt");
    write("root/__init__.py");
    const roots = [path.join(tmpDir, "root")];
    expect(
      dottedModuleOf(path.join(tmpDir, "elsewhere.py"), { roots }),
    ).toBeNull();
    expect(
      dottedModuleOf(path.join(tmpDir, "root/notes.txt"), { roots }),
    ).toBeNull();
    expect(
      dottedModuleOf(path.join(tmpDir, "root/__init__.py"), { roots }),
    ).toBeNull();
  });
});

describe("resolveAbsoluteModule: casing", () => {
  it("abstains on a wrongly-cased import instead of resolving on a case-keeping filesystem", () => {
    write("root/myapp/orders.py");
    const result = resolveAbsoluteModule("myapp.Orders", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result).toEqual({ status: "unresolved", reason: "external" });
  });

  it("abstains when a directory segment's casing is wrong", () => {
    write("root/myapp/wrappers/restx.py");
    const result = resolveAbsoluteModule("Myapp.wrappers.restx", {
      roots: [path.join(tmpDir, "root")],
    });
    expect(result).toEqual({ status: "unresolved", reason: "external" });
  });
});
