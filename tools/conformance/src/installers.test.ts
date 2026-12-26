import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { INSTALLERS } from "./installers.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

describe("the version a manifest asks for", () => {
  let dir = "";

  beforeEach(() => {
    dir = runDirectory(path.join(os.tmpdir(), "suss-conformance"), "manifest");
  });

  afterEach(() => {
    removeRunDirectory(dir);
  });

  it("comes from either list of a package.json", () => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: { express: "5.3.0" },
        devDependencies: { "@types/express": "5.0.6" },
      }),
    );

    expect(INSTALLERS.npm.pinned(dir, "express")).toBe("5.3.0");
    expect(INSTALLERS.npm.pinned(dir, "@types/express")).toBe("5.0.6");
  });

  it("comes from the package's own line of a requirements.txt", () => {
    fs.writeFileSync(
      path.join(dir, "requirements.txt"),
      "Flask==3.1.3\nflask-restx==1.3.2\n",
    );

    expect(INSTALLERS.pip.pinned(dir, "flask-restx")).toBe("1.3.2");
    expect(INSTALLERS.pip.pinned(dir, "restx")).toBeUndefined();
  });

  it("comes from a Gemfile, and the installed one from its lock file", () => {
    fs.writeFileSync(path.join(dir, "Gemfile"), 'gem "rails", "8.1.3.1"\n');
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "GEM\n  specs:\n    rails (8.1.3.1)\n      actionpack (= 8.1.3.1)\n\nDEPENDENCIES\n  rails (= 8.1.3.1)\n",
    );

    expect(INSTALLERS.bundler.pinned(dir, "rails")).toBe("8.1.3.1");
    expect(INSTALLERS.bundler.installed(dir, "rails")).toBe("8.1.3.1");
  });

  it("comes from a go.mod require block or single-line require", () => {
    fs.writeFileSync(
      path.join(dir, "go.mod"),
      "module example.com/app\n\ngo 1.23.12\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n)\n",
    );

    expect(INSTALLERS.go.pinned(dir, "github.com/gin-gonic/gin")).toBe(
      "v1.10.0",
    );
    expect(
      INSTALLERS.go.pinned(dir, "github.com/gin-gonic/other"),
    ).toBeUndefined();
    expect(INSTALLERS.go.pinned(dir, "go")).toBe("1.23.12");
  });
});
