import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { quietly } from "./__fixtures__/quietly.js";
import { checkDir } from "./check.js";
import { checkAt } from "./checkAt.js";
import { inspectDir } from "./inspect.js";

/** Two packages of one workspace. No file here declares what `makeOutside` gives. */
const FILES: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({
    name: "acme",
    private: true,
    workspaces: ["packages/*"],
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      module: "nodenext",
      moduleResolution: "nodenext",
      target: "es2022",
      strict: true,
      paths: { "@acme/groups": ["./packages/groups/src/index.ts"] },
    },
    include: ["packages/*/src"],
  }),
  "packages/groups/package.json": JSON.stringify({
    name: "@acme/groups",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/groups/src/index.ts": `
import { makeOutside } from "outside";

export function openGroup(at: string) {
  return makeOutside(at);
}

export const store = makeOutside("store");
`,
  "packages/app/package.json": JSON.stringify({
    name: "@acme/app",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/app/src/index.ts": `
import { openGroup, store } from "@acme/groups";

export function onResult() {
  return openGroup("a").walk();
}

export function onFunction() {
  return openGroup.walk();
}

export function onConstant() {
  return store.walk();
}
`,
};

const WHY =
  "it calls walk on openGroup or on what openGroup returns, and suss doesn't know that value's methods";

describe("a call to a method of what a package exports", () => {
  let root: string;
  let dir: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-methods-"));
    for (const [file, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    dir = path.join(root, "summaries");
    await quietly([
      "extract",
      "-p",
      path.join(root, "tsconfig.json"),
      "-f",
      "package-exports",
      "--no-cache",
      "-o",
      path.join(dir, "code.json"),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function printed(command: () => void): string {
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    command();
    return written.mock.calls.map(([chunk]) => String(chunk)).join("");
  }

  it("is listed by check with the reason, on the function and on what it returns", () => {
    const [, listed = ""] = printed(() => checkDir({ dir })).split(
      "2 calls to methods that suss doesn't know were not checked:\n",
    );
    const lines = listed.split("\n").slice(0, 2);

    expect(lines[0]).toContain("::onResult#fn:@acme/groups::openGroup.walk");
    expect(lines[1]).toContain("::onFunction#fn:@acme/groups::openGroup.walk");
    expect(lines.every((line) => line.endsWith(`: ${WHY}`))).toBe(true);
  });

  it("is a client without a provider when it's on a constant, which has no summary", () => {
    const [, clients = ""] = printed(() => checkDir({ dir, all: true })).split(
      "Clients without a provider to compare against:\n",
    );

    expect(clients).toMatch(/^ {2}fn:@acme\/groups::store\.walk\n.*onConstant/);
    expect(clients).not.toContain("it calls walk on store");
  });

  it("is listed by check for the file it's in", () => {
    expect(
      printed(() => checkAt({ dir, at: "packages/app/src/index.ts" })),
    ).toContain(WHY);
  });

  it("is listed by inspect", () => {
    expect(printed(() => inspectDir({ dir }))).toContain(
      `  onResult: ${WHY}\n`,
    );
  });
});
