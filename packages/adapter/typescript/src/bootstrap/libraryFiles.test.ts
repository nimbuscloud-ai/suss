import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  ModuleKind,
  ModuleResolutionKind,
  Project,
  ScriptTarget,
} from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { shareLibraryFiles } from "./libraryFiles.js";

import type { CompilerOptions, ts } from "ts-morph";

const ARRAYS = "/node_modules/typescript/lib/lib.es5.d.ts";

const THING = `
  declare global {
    namespace Served {
      interface Request { path: string }
    }
  }
  export interface Options { retries: number }
  export class Client { send(): void }
`;

let root: string;
let thing: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-libs-")));
  thing = path.join(root, "node_modules/@types/thing/index.d.ts");
  fs.mkdirSync(path.dirname(thing), { recursive: true });
  fs.writeFileSync(thing, THING);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A project over the temporary directory, holding one file with this text. */
function projectWith(text: string, options: CompilerOptions = {}): Project {
  const project = new Project({
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
      types: [],
      ...options,
    },
  });
  shareLibraryFiles(project);
  project.createSourceFile(
    path.join(root, "main.ts"),
    `import type { Client, Options } from "thing";
    export declare const list: string[];
    export declare const options: Options;
    export declare const client: Client;
    export declare const request: Served.Request;
    ${text}`,
  );
  return project;
}

function propertiesOf(project: Project, variable: string): string[] {
  return project
    .getSourceFileOrThrow("main.ts")
    .getVariableDeclarationOrThrow(variable)
    .getType()
    .getProperties()
    .map((property) => property.getName());
}

function parsedIn(project: Project, file: string): ts.SourceFile {
  const parsed = project.getProgram().compilerObject.getSourceFile(file);
  if (parsed === undefined) {
    throw new Error(`the project has not loaded ${file}`);
  }
  return parsed;
}

/** The file as the language service sees it, which keeps a program of its own. */
function servedIn(project: Project, file: string): ts.SourceFile | undefined {
  return project
    .getLanguageService()
    .compilerObject.getProgram()
    ?.getSourceFile(file);
}

/** Every name a file declares, however deep, with how many places declare it. */
function outlineOf(file: ts.SourceFile): string[] {
  const lines: string[] = [];
  const visit = (symbols: ts.SymbolTable | undefined, above: string): void => {
    for (const [name, symbol] of symbols ?? []) {
      const at = `${above}/${String(name)}`;
      lines.push(`${at} ${symbol.flags} ${symbol.declarations?.length}`);
      visit(symbol.members, at);
      visit(symbol.exports, at);
    }
  };
  const { locals, symbol } = file as unknown as {
    locals?: ts.SymbolTable;
    symbol?: ts.Symbol;
  };
  visit(locals, "");
  visit(symbol?.exports, "exports");
  return lines;
}

const ADDITIONS = `
  declare global {
    interface Array<T> { added(): T }
    namespace Served {
      interface Request { added: string }
    }
  }
  declare module "thing" {
    interface Options { added: number }
    interface Client { added(): void }
  }
`;

describe("shareLibraryFiles", () => {
  it("gives two projects the same parsed libraries", () => {
    const first = projectWith("");
    const second = projectWith("");

    expect(parsedIn(second, ARRAYS)).toBe(parsedIn(first, ARRAYS));
    expect(parsedIn(second, thing)).toBe(parsedIn(first, thing));
    expect(parsedIn(second, path.join(root, "main.ts"))).not.toBe(
      parsedIn(first, path.join(root, "main.ts")),
    );
  });

  it.each([
    ["the default library", "list"],
    ["a namespace a package declares for everyone", "request"],
    ["an interface a package exports", "options"],
    ["a class a package exports", "client"],
  ])(
    "keeps what one project adds to %s from the others",
    (_library, variable) => {
      const before = projectWith("");
      const seenBefore = propertiesOf(before, variable);
      const adding = projectWith(ADDITIONS);
      expect(propertiesOf(adding, variable)).toContain("added");
      expect(parsedIn(adding, thing)).toBe(parsedIn(before, thing));

      const after = projectWith("");
      expect(parsedIn(after, thing)).toBe(parsedIn(adding, thing));
      expect(seenBefore).not.toContain("added");
      expect(propertiesOf(after, variable)).toEqual(seenBefore);
      expect(propertiesOf(before, variable)).toEqual(seenBefore);
    },
  );

  it("leaves the names in a shared file as they were when a project adds to them", () => {
    const first = projectWith("");
    propertiesOf(first, "list");
    const arrays = parsedIn(first, ARRAYS);
    const things = parsedIn(first, thing);
    const outlines = [arrays, things].map(outlineOf);
    expect(outlines[0]?.length).toBeGreaterThan(500);
    expect(outlines[1]).toContain("/__global/Served/Request/path 4 1");

    const adding = projectWith(ADDITIONS);
    adding.getPreEmitDiagnostics();

    expect(parsedIn(adding, ARRAYS)).toBe(arrays);
    expect(parsedIn(adding, thing)).toBe(things);
    expect([arrays, things].map(outlineOf)).toEqual(outlines);
  });

  it.each<[string, CompilerOptions]>([
    ["language version", { target: ScriptTarget.ES2020 }],
    ["strictness", { strict: true }],
    [
      "module system",
      {
        module: ModuleKind.Node16,
        moduleResolution: ModuleResolutionKind.Node16,
      },
    ],
  ])("parses a file again for another %s", (_setting, options) => {
    expect(parsedIn(projectWith("", options), ARRAYS)).not.toBe(
      parsedIn(projectWith(""), ARRAYS),
    );
  });

  it("reads a package again after its file changed on disk", () => {
    const old = projectWith("");
    expect(propertiesOf(old, "options")).toEqual(["retries"]);

    fs.writeFileSync(thing, THING.replace("retries", "attempts"));

    expect(propertiesOf(projectWith(""), "options")).toEqual(["attempts"]);
    expect(propertiesOf(old, "options")).toEqual(["retries"]);
  });

  it("shows a project the new text when it refreshes a shared file", () => {
    const project = projectWith("");
    const other = projectWith("");
    expect(propertiesOf(project, "options")).toEqual(["retries"]);
    expect(propertiesOf(other, "options")).toEqual(["retries"]);

    fs.writeFileSync(thing, THING.replace("retries", "attempts"));
    project.addSourceFileAtPath(thing).refreshFromFileSystemSync();

    expect(propertiesOf(project, "options")).toEqual(["attempts"]);
    expect(propertiesOf(other, "options")).toEqual(["retries"]);
  });

  it("gives the language service the shared file", () => {
    projectWith("").getTypeChecker();
    const project = projectWith("");

    expect(servedIn(project, ARRAYS)).toBe(parsedIn(project, ARRAYS));
  });

  it("gives the language service the new text of a refreshed file", () => {
    projectWith("").getTypeChecker();
    const project = projectWith("");
    // The first program adds the libraries to the project's list of files. The
    // next is built from that list, and is kept until a version changes.
    servedIn(project, thing);
    project.createSourceFile(path.join(root, "second.ts"), "export {};");
    expect(servedIn(project, thing)?.text).toContain("retries");

    fs.writeFileSync(thing, THING.replace("retries", "attempts"));
    project.addSourceFileAtPath(thing).refreshFromFileSystemSync();

    expect(servedIn(project, thing)?.text).toContain("attempts");
  });

  it("lets go of the files parsed with settings nobody used lately", () => {
    const first = parsedIn(projectWith(""), ARRAYS);
    for (const target of [
      ScriptTarget.ES2018,
      ScriptTarget.ES2019,
      ScriptTarget.ES2020,
      ScriptTarget.ES2021,
    ]) {
      parsedIn(projectWith("", { target }), ARRAYS);
    }

    expect(parsedIn(projectWith(""), ARRAYS)).not.toBe(first);
  });
});
