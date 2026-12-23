import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ts } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readTsconfig } from "./lazyProjectInit.js";
import { openWholeProject } from "./refusedFiles.js";
import { readDirectoryNoting } from "./refusedFolders.js";

let dir = "";
const at = (name: string): string => path.join(dir, name);

/** Root can list a folder whatever its permissions are. */
const isRoot = process.getuid?.() === 0;

function write(name: string, text = ""): void {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true });
  fs.writeFileSync(at(name), text);
}

const shut: string[] = [];

function shutFolder(name: string): void {
  write(`${name}/inside.ts`);
  fs.chmodSync(at(name), 0o000);
  shut.push(at(name));
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "folders-")));
});

afterEach(() => {
  for (const folder of shut.splice(0)) {
    fs.chmodSync(folder, 0o755);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the files of a tsconfig", () => {
  it("are the ones TypeScript lists, through links and without what's excluded", () => {
    for (const name of [
      "app.ts",
      "README.md",
      "src/orders.ts",
      "src/orders.test.ts",
      "src/deep/er/one.tsx",
      "build/out.ts",
      "node_modules/pkg/index.ts",
      ".hidden/one.ts",
    ]) {
      write(name);
    }
    fs.symlinkSync(at("src/deep"), at("linked"));
    fs.symlinkSync(at("src/orders.ts"), at("same.ts"));
    fs.symlinkSync(at("gone"), at("broken.ts"));
    fs.symlinkSync(at("."), at("src/loop"));
    const refused = new Map<string, unknown>();
    const asked: Parameters<ts.ParseConfigHost["readDirectory"]> = [
      dir,
      [".ts", ".tsx"],
      ["build", "**/*.test.ts"],
      ["**/*", "missing/**/*"],
      undefined,
    ];

    const listed = readDirectoryNoting(refused)(...asked);

    expect(listed).toEqual(ts.sys.readDirectory(...asked));
    expect(listed).toContain(at("src/orders.ts"));
    expect(refused.size).toBe(0);
  });
});

describe.skipIf(isRoot)("a folder suss can't list", () => {
  const refusedBy = (tsconfig: object): string[] => {
    write("tsconfig.json", JSON.stringify(tsconfig));
    return [...readTsconfig(at("tsconfig.json")).refusedFolders.keys()].sort();
  };

  it("is refused where the tsconfig includes it", () => {
    write("src/app.ts");
    shutFolder("src/shut");
    shutFolder("pgdata");

    expect(refusedBy({})).toEqual([at("pgdata"), at("src/shut")]);
    expect(refusedBy({ include: ["src"] })).toEqual([at("src/shut")]);
    expect(refusedBy({ files: ["src/app.ts"] })).toEqual([]);
  });

  it.each(["pgdata", "pgdata/", "pgdata/**", "**/pgdata", "./pgdata/**/*"])(
    "isn't refused where the tsconfig excludes %s",
    (excluded) => {
      write("app.ts");
      shutFolder("pgdata");

      expect(refusedBy({ exclude: [excluded] })).toEqual([]);
    },
  );

  it("is refused where a tsconfig it references includes it", () => {
    write("web/app.ts");
    write("web/tsconfig.json", "{}");
    shutFolder("web/shut");
    shutFolder("pgdata");

    expect(refusedBy({ files: [], references: [{ path: "./web" }] })).toEqual([
      at("web/shut"),
    ]);
  });

  it("doesn't keep a project from being opened", () => {
    write("app.ts", "export const one = 1;\n");
    write("tsconfig.json", "{}");
    shutFolder("pgdata");

    const files = openWholeProject(at("tsconfig.json")).getSourceFiles();

    expect(files.map((file) => file.getFilePath())).toEqual([at("app.ts")]);
  });
});
