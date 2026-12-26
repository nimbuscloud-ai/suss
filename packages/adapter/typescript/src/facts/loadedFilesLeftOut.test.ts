import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import { loadedFilesLeftOutOf } from "./loadedFilesLeftOut.js";

const FILES = [
  "src/routes/orders.ts",
  "src/routes/users.ts",
  "src/routes/users.test.ts",
  "src/plugins/cors.ts",
  "src/settings/live.ts",
];

let root: string;

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-loaded-left-out-")),
  );
  for (const name of FILES) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export default () => {};");
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const LOADS_ROUTES = `import fs from "node:fs";
import path from "node:path";
const routes = path.join(import.meta.dirname, "routes");
for (const file of fs.readdirSync(routes)) {
  await import(path.join(routes, file));
}
`;

/** Each folder and how many of its files the app loads and the run leaves out, when the run reads `read`. */
function leftOut(
  text: string,
  { read = [], name = "src/app.ts" }: { read?: string[]; name?: string } = {},
): string[] {
  const project = new Project({ compilerOptions: testCompilerOptions });
  const app = project.createSourceFile(path.join(root, name), text);
  return loadedFilesLeftOutOf([app], {
    read: new Set([name, ...read].map((one) => path.join(root, one))),
    tsconfig: path.join(root, "tsconfig.json"),
  }).map(
    ({ folder, count, example }) =>
      `${count} in ${path.relative(root, folder)}, ${path.relative(root, example)}`,
  );
}

describe("the files a loop loads that the run leaves out", () => {
  it("are counted for each folder, without the tests in it", () => {
    expect(leftOut(LOADS_ROUTES)).toEqual([
      "2 in src/routes, src/routes/orders.ts",
    ]);
    expect(
      leftOut(`${LOADS_ROUTES}
const plugins = path.join(import.meta.dirname, "plugins");
fs.readdirSync(plugins).map((file) => import(path.join(plugins, file)));`),
    ).toEqual([
      "2 in src/routes, src/routes/orders.ts",
      "1 in src/plugins, src/plugins/cors.ts",
    ]);
  });

  it("are the ones the run doesn't read", () => {
    expect(leftOut(LOADS_ROUTES, { read: ["src/routes/orders.ts"] })).toEqual([
      "1 in src/routes, src/routes/users.ts",
    ]);
    expect(
      leftOut(LOADS_ROUTES, {
        read: ["src/routes/orders.ts", "src/routes/users.ts"],
      }),
    ).toEqual([]);
  });

  it("don't have a file loaded outside a loop among them, or one that a test loads", () => {
    expect(
      leftOut(
        `import path from "node:path"; await import(path.join(import.meta.dirname, "settings", "live.ts"));`,
      ),
    ).toEqual([]);
    expect(leftOut(LOADS_ROUTES, { name: "src/app.test.ts" })).toEqual([]);
  });
});
