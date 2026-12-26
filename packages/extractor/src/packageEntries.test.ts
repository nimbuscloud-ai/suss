import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { packageEntriesOf } from "./packageEntries.js";

describe("the files a package.json points to", () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-package-entries-"));
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /** Each path as it is written, without the endings that Node tries. */
  function entriesOf(text: string): string[] {
    fs.writeFileSync(path.join(folder, "package.json"), text);
    return packageEntriesOf(folder)
      .filter((_, index) => index % 3 === 0)
      .map(({ file, from }) => `${from} ${path.relative(folder, file)}`);
  }

  it.each([
    ["main", { main: "./dist/server.js" }, ["app dist/server.js"]],
    ["nothing, for which Node loads index.js", {}, ["app index.js"]],
    [
      "exports as one path",
      { main: "a", exports: "./b.js" },
      ["app a", "app b.js"],
    ],
    [
      "exports with conditions",
      {
        main: "a",
        exports: {
          ".": { import: "./esm.js", require: "./cjs.js" },
          "./internal": null,
        },
      },
      ["app a", "app esm.js", "app cjs.js"],
    ],
    [
      "bin as one path, after what the app runs",
      { bin: "./cli.js", main: "a" },
      ["app a", "bin cli.js"],
    ],
    [
      "bin with a name for each",
      { main: "a", bin: { shop: "shop.js", "shop-admin": "admin.js" } },
      ["app a", "bin shop.js", "bin admin.js"],
    ],
    [
      "each word of a script that runs the app",
      {
        main: "a",
        scripts: {
          start: `node "build/server.js"`,
          "worker:mail": "node jobs/mail",
          build: "node build.js",
          test: "vitest run",
        },
      },
      ["app a", "app node", "app build/server.js", "app node", "app jobs/mail"],
    ],
    ["scripts that aren't an object", { main: "a", scripts: "x" }, ["app a"]],
  ])("come from %s", (_, manifest, expected) => {
    expect(entriesOf(JSON.stringify(manifest))).toEqual(expected);
  });

  it("can leave out the ending, or point to a folder", () => {
    fs.writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ main: "lib" }),
    );
    expect(packageEntriesOf(folder).map(({ file }) => file)).toEqual([
      path.join(folder, "lib"),
      path.join(folder, "lib.js"),
      path.join(folder, "lib/index.js"),
    ]);
  });

  it.each([
    ["isn't JSON", "{ main:"],
    ["is null", "null"],
    ["is a string", `"server.js"`],
  ])("are none when it %s", (_, text) => {
    expect(entriesOf(text)).toEqual([]);
  });

  it("are none in a folder without one", () => {
    expect(packageEntriesOf(folder)).toEqual([]);
  });
});
