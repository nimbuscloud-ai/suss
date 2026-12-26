// A project that lists both SQLModel and SQLAlchemy, through each place
// that picks or loads packs. The SQLModel pack has all of SQLAlchemy's
// patterns, so the project is read once, with that pack.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILTIN_FRAMEWORKS, builtinDeclarations, extract } from "./extract.js";
import { withoutIncludedPacks } from "./includedPacks.js";
import { inspectProject } from "./init.js";
import { commandFor, declaredReads } from "./projectRead.js";
import { whyPacksFor } from "./whyPacks.js";

import type { ReadEntry } from "./projectRead.js";

const FIXTURE = path.resolve(
  import.meta.dirname,
  "../../../fixtures/effect-placement-python",
);
const CONFIG = '{"storageSystem":"postgresql"}';
const LEFT_OUT =
  "Left out the sqlalchemy pack, because the sqlmodel pack reads everything it reads.\n";

let dir: string;
let previousExitCode: typeof process.exitCode;
let printed: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-included-packs-"));
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  printed = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    printed += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

const read = (...frameworks: string[]) =>
  extract({
    dir: FIXTURE,
    lang: "python",
    frameworks,
    output: path.join(dir, "code.json"),
    noCache: true,
  });

const python = (packs: string[]) => ({
  kind: "extract",
  language: "python",
  packs,
});

describe("a pack that another pack in the project includes", () => {
  it("is an -f name every declaration spells right", async () => {
    const included = (await builtinDeclarations()).flatMap(
      ({ declares }) => declares.includes ?? [],
    );

    expect(included).toEqual(["sqlalchemy"]);
    expect(Object.keys(BUILTIN_FRAMEWORKS)).toEqual(
      expect.arrayContaining(included),
    );
  });

  it("stays when the pack that includes it isn't there", async () => {
    const declared = await builtinDeclarations();
    const left = (names: string[]) =>
      withoutIncludedPacks(names, (name) => name, declared);

    expect(left(["fastapi", "sqlalchemy"])).toEqual(["fastapi", "sqlalchemy"]);
    expect(left(["sqlalchemy", "sqlmodel"])).toEqual(["sqlmodel"]);
  });

  it("is left out of what init suggests, in either order", async () => {
    for (const libraries of ["sqlmodel\nsqlalchemy", "sqlalchemy\nsqlmodel"]) {
      write("requirements.txt", `fastapi\n${libraries}\npsycopg2-binary\n`);

      const names = (await inspectProject(dir)).suggestions.map(
        (suggestion) => suggestion.name,
      );

      expect(names).toContain("sqlmodel");
      expect(names).not.toContain("sqlalchemy");
    }
  });

  it("is left out of a bare read of the project", async () => {
    write("requirements.txt", "fastapi\nsqlmodel\nsqlalchemy\naiosqlite\n");
    write("main.py", "import fastapi\n");

    const { reads } = await declaredReads(dir);

    expect(
      reads.flatMap((entry) => (entry.kind === "extract" ? entry.packs : [])),
    ).toEqual(
      expect.arrayContaining([
        "fastapi",
        'sqlmodel={"storageSystem":"sqlite"}',
      ]),
    );
    expect(JSON.stringify(reads)).not.toContain("sqlalchemy");
  });

  it("is left out of an extract that asks for both, which says so and doesn't fail", async () => {
    const alone = await read("fastapi", `sqlmodel=${CONFIG}`);
    expect(printed).not.toContain("Left out");

    const both = await read(
      "fastapi",
      `sqlalchemy=${CONFIG}`,
      `sqlmodel=${CONFIG}`,
    );

    expect(both).toEqual(alone);
    expect(printed).toContain(LEFT_OUT);
    expect(process.exitCode).toBeUndefined();
  });

  it("doesn't ask for a config it won't use", async () => {
    await read("fastapi", "sqlalchemy", `sqlmodel=${CONFIG}`);

    expect(printed).toContain(LEFT_OUT);
    expect(printed).not.toMatch(/no-config/);
  });

  it("is read when the pack that includes it has no config", async () => {
    await read("fastapi", `sqlalchemy=${CONFIG}`, "sqlmodel");

    expect(printed).not.toContain("Left out");
    expect(printed).toMatch(/no-config\s+sqlmodel/);
  });

  it("is left out of the packs a why question loads", async () => {
    write(
      "suss.json",
      JSON.stringify({
        version: 1,
        read: [python([`sqlalchemy=${CONFIG}`, `sqlmodel=${CONFIG}`])],
      }),
    );

    const { packs, unloaded } = await whyPacksFor(dir);

    expect(packs.python?.map((pack) => pack.name)).toEqual(["sqlmodel"]);
    expect(unloaded).toEqual([]);
  });

  it("doesn't stop a suss.json without folders from being matched to its projects", async () => {
    for (const folder of ["billing", "orders"]) {
      write(`${folder}/requirements.txt`, "fastapi\nsqlmodel\nsqlalchemy\n");
      write(`${folder}/main.py`, "import fastapi\n");
    }
    const both = python(["fastapi", "sqlalchemy", "sqlmodel"]);
    write("suss.json", JSON.stringify({ version: 1, read: [both, both] }));

    const { reads } = await declaredReads(dir);

    expect(reads.map((entry) => commandFor(entry as ReadEntry))).toEqual([
      expect.stringContaining("--dir billing"),
      expect.stringContaining("--dir orders"),
    ]);
  });
});
