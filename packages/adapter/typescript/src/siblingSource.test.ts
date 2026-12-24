/**
 * A run loads a sibling package's source as soon as the project imports the
 * package. What suss reads in the project's own files stays the same.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "./adapter.js";
import { clearPackageExportsCache } from "./discovery/packageExports.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const pack: PatternPack = {
  name: "shop-client",
  languages: ["typescript"],
  protocol: "http",
  discovery: [
    {
      kind: "client",
      match: {
        type: "clientCall",
        importModule: "./apiClient",
        importName: "createApi",
      },
    },
  ],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
  libraryEnvVars: [{ module: "@acme-tools/", prefixes: ["TOOLS_"] }],
};

const FILES: Readonly<Record<string, string>> = {
  "shop/tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ES2022",
      moduleResolution: "bundler",
      types: [],
    },
    include: ["src"],
  }),
  "shop/package.json": '{ "name": "shop" }',
  "shop/src/apiClient.ts":
    "export function createApi(): any {\n  return {};\n}\n",
  "shop/src/orders/load.ts": `import { log } from "@acme-tools/logger";
import { label } from "@acme/labels";
import { createApi } from "../apiClient";
const api = createApi();
export async function loadOrder(id: string) {
  log(label(id));
  return api.get("/orders/1");
}
`,
  "labels/dist/index.d.ts":
    "export declare function label(id: string): string;\n",
  "labels/src/index.ts": 'export { label } from "./label";\n',
  "labels/src/label.ts": `import { log } from "@acme-tools/logger";
export function label(id: string): string {
  log(id);
  return id;
}
`,
};

describe("a project that imports a sibling package", () => {
  let repo = "";

  beforeEach(() => {
    repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-sibling-source-")),
    );
    for (const [name, text] of Object.entries(FILES)) {
      write(name, text);
    }
    fs.mkdirSync(path.join(repo, "shop/node_modules/@acme"), {
      recursive: true,
    });
    fs.symlinkSync(
      path.join(repo, "labels"),
      path.join(repo, "shop/node_modules/@acme/labels"),
      "dir",
    );
  });

  afterEach(() => {
    clearPackageExportsCache();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  function write(name: string, text: string): void {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  const summariesWith = (types: string): Promise<BehavioralSummary[]> => {
    write(
      "labels/package.json",
      JSON.stringify({ name: "@acme/labels", types }),
    );
    return createTypeScriptAdapter({
      tsConfigFilePath: path.join(repo, "shop/tsconfig.json"),
      frameworks: [pack],
      cacheDir: null,
    }).extractAll();
  };

  describe.each([
    ["built files", "dist/index.d.ts"],
    ["source", "src/index.ts"],
  ])("whose package.json points at %s", (_where, types) => {
    it("still finds the module a pack points at in the project", async () => {
      const summaries = await summariesWith(types);

      expect(
        summaries
          .filter((one) => one.kind === "client")
          .map((one) => one.identity.name),
      ).toEqual(["loadOrder"]);
    });

    it("says a library is loaded in the project's file, when the sibling loads it too", async () => {
      const summaries = await summariesWith(types);
      const marker = summaries.find(
        (one) => one.metadata?.libraryEnvReads !== undefined,
      );

      expect(marker?.location.file).toMatch(/shop\/src\/orders\/load\.ts$/);
    });
  });
});
