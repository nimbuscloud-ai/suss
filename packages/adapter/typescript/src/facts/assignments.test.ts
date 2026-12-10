import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { valueLeftByWrites } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import {
  describeWrites,
  isWrittenAgain,
  keepsWhatCallersPass,
  valuesReplacedIn,
  writesToBinding,
} from "./assignments.js";

import type { Project } from "ts-morph";

function projectOf(source: string): Project {
  const project = createTestProject();
  project.createSourceFile("/mod.ts", source);
  return project;
}

function bindingOf(project: Project, name: string) {
  return project
    .getSourceFileOrThrow("/mod.ts")
    .getVariableDeclarationOrThrow(name);
}

function settledText(project: Project, name: string): string | null {
  const { values, inOrder } = writesToBinding(bindingOf(project, name));
  const key = valueLeftByWrites(describeWrites(values), inOrder);
  return key === null ? null : (values[Number(key)]?.getText() ?? null);
}

describe("isWrittenAgain", () => {
  it("counts ++ and -- on the name as writes, and a read as none", () => {
    const project = projectOf(`
      let up = 0;
      let down = 0;
      let read = 0;
      up++;
      --down;
      console.log(read + 1);
    `);

    expect(isWrittenAgain(bindingOf(project, "up"))).toBe(true);
    expect(isWrittenAgain(bindingOf(project, "down"))).toBe(true);
    expect(isWrittenAgain(bindingOf(project, "read"))).toBe(false);
  });

  it.each([
    ["a list pattern", "[url] = row;"],
    ["a list pattern with a default", '[url = "/third"] = row;'],
    ["the rest of a list", "[, ...url] = row;"],
    ["a shorthand property", "({ url } = row);"],
    ["a shorthand property with a default", '({ url = "/third" } = row);'],
    ["a property", "({ path: url } = row);"],
    ["a property with a default", '({ path: url = "/third" } = row);'],
    ["the rest of an object", "({ path, ...url } = row);"],
    ["a nested pattern", "({ path: [url] } = row);"],
    ["the head of a for of", "for (url of row) {}"],
    ["the head of a for in", "for (url in row) {}"],
    ["a pattern in the head of a for of", "for ([url] of row) {}"],
    ["parentheses", '(url) = "/second";'],
    ["a cast", '(url as string) = "/second";'],
    ["an assertion that it isn't null", 'url! = "/second";'],
    ["an increment in parentheses", "(url)++;"],
    ["a logical assignment", 'url ||= "/second";'],
    ["an assignment inside an expression", 'row && (url = "/second");'],
    ["a nested function", 'const set = () => { url = "/second"; };'],
  ])("counts a write through %s", (_, write) => {
    const project = projectOf(`
      declare const row: any;
      let path: any;
      let url: any = "/first";
      ${write}
    `);

    expect(isWrittenAgain(bindingOf(project, "url"))).toBe(true);
  });

  it.each([
    ["is read in a pattern's default", "let other; [other = url] = row;"],
    ["is the key of a property written", "({ url: path } = row);"],
    ["is read to index what is written", "row[url] = 1;"],
    ["is the object of a field written", "url.path = 1;"],
    ["is the name of a field written", "row.url = 1;"],
    ["is the head of a for that declares it", "for (const url of row) {}"],
    ["is shadowed where it is written", "{ let url; url = 1; }"],
    ["is negated", "!url; -url;"],
  ])("counts no write where the name %s", (_, statement) => {
    const project = projectOf(`
      declare const row: any;
      let path: any;
      let url: any = "/first";
      ${statement}
    `);

    expect(isWrittenAgain(bindingOf(project, "url"))).toBe(false);
  });

  it.each([
    'var url = "/second";',
    "var { url } = row;",
    "var { path: url } = row;",
    "var { path: { to: url } } = row;",
    "var [url] = row;",
    "var [, ...url] = row;",
    "for (var url of row) {}",
    "for (var url in row) {}",
    "for (var { url } of row) {}",
    'if (row) { var url = "/second"; }',
  ])(
    "counts a second var of the name as a write to the first, in %s",
    (second) => {
      const project = projectOf(`
      declare const row: any;
      var url: any = "/first";
      ${second}
    `);

      expect(isWrittenAgain(bindingOf(project, "url"))).toBe(true);
    },
  );

  it.each([
    "var url;",
    "var { url: path } = row;",
    "var { path = ({ url }) => url } = row;",
    "for (var path of row) {}",
  ])("counts no write to a var in %s", (second) => {
    const project = projectOf(`
      declare const row: any;
      var url: any = "/first";
      ${second}
    `);

    expect(isWrittenAgain(bindingOf(project, "url"))).toBe(false);
  });

  it.each([
    "var { url } = row;",
    "var [url] = row;",
    "for (var [url] of row) {}",
  ])("counts no write to the only name that %s declares", (only) => {
    const project = projectOf(`declare const row: any; ${only}`);
    const [element] = project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.BindingElement);

    expect(element === undefined || isWrittenAgain(element)).toBe(false);
  });

  it("counts a write to a parameter and to a name a pattern binds", () => {
    const project = projectOf(`
      function send(url: string, kept: string) {
        let { path, other } = { path: "/first", other: "/first" };
        url = "/second";
        path = "/second";
      }
    `);
    const send = project
      .getSourceFileOrThrow("/mod.ts")
      .getFunctionOrThrow("send");
    const writtenAgain = [
      ...send.getParameters(),
      ...send.getDescendantsOfKind(SyntaxKind.BindingElement),
    ].filter(isWrittenAgain);

    expect(writtenAgain.map((declared) => declared.getName())).toEqual([
      "url",
      "path",
    ]);
  });
});

describe("valuesReplacedIn", () => {
  function replacedBy(write: string): string {
    const project = projectOf(`
      declare const other: any;
      function send(opts: any) { ${write} }
    `);
    const [parameter] = project
      .getSourceFileOrThrow("/mod.ts")
      .getFunctionOrThrow("send")
      .getParameters();
    if (parameter === undefined) {
      throw new Error("send has no parameter");
    }
    expect(keepsWhatCallersPass(parameter)).toBe(
      valuesReplacedIn(parameter) !== "any",
    );
    return valuesReplacedIn(parameter);
  }

  it.each([
    ["none", "nothing writes it", ""],
    ["none", "a field of it is written", "opts.path = other;"],
    ["missing", "it falls back with ??", "opts = (opts ?? other)!;"],
    ["missing", "it falls back with ??=", "opts ??= {};"],
    ["falsy", "it falls back with ||", "opts = opts || {};"],
    ["falsy", "it falls back with ||=", "opts ||= {};"],
    ["falsy", "it falls back twice", "opts ??= other; opts ||= {};"],
    ["any", "it is set to something else", "opts = other;"],
    ["any", "it falls back off something else", "opts = other || opts;"],
    ["any", "it is set only when it is there", "opts &&= other;"],
    ["any", "it keeps only what is falsy", "opts = opts && other;"],
    ["any", "it is combined with something", "opts += other;"],
    ["any", "a spread builds it again", "opts = { ...opts, path: other };"],
    ["any", "a pattern writes it", "[opts] = other;"],
    [
      "any",
      "one of two writes replaces it",
      "opts = opts || {}; opts = other;",
    ],
  ])("says %s where %s", (replaced, _, write) => {
    expect(replacedBy(write)).toBe(replaced);
  });
});

describe("describeWrites", () => {
  it("settles on the construction a guard writes once", () => {
    const project = projectOf(`
      declare class Client {}
      let cachedClient: Client | null = null;
      if (Math.random() > 0.5) {
        cachedClient = new Client();
      }
    `);

    expect(settledText(project, "cachedClient")).toBe("new Client()");
  });

  it("settles on an object literal a guard writes into an uninitialized name", () => {
    const project = projectOf(`
      declare const parsed: Record<string, string | undefined>;
      let db: { instance: string | undefined };
      if (parsed.DB_INSTANCE) {
        db = { instance: parsed.DB_INSTANCE };
      }
    `);

    expect(settledText(project, "db")).toBe("{ instance: parsed.DB_INSTANCE }");
  });

  it("settles on nothing when two guards write different object literals", () => {
    const project = projectOf(`
      declare const flag: boolean;
      let db: { name: string };
      if (flag) {
        db = { name: "a" };
      } else {
        db = { name: "b" };
      }
    `);

    expect(settledText(project, "db")).toBe(null);
  });

  it("reads the value of a ??= write as the write's construction", () => {
    const project = projectOf(`
      declare function build(): unknown;
      let cachedClient: unknown = null;
      function useIt() {
        cachedClient ??= build();
      }
    `);

    expect(settledText(project, "cachedClient")).toBe("build()");
  });

  it("reads the value of a ||= write as the write's construction", () => {
    const project = projectOf(`
      declare function build(): unknown;
      let cachedClient: unknown = null;
      function useIt() {
        cachedClient ||= build();
      }
    `);

    expect(settledText(project, "cachedClient")).toBe("build()");
  });

  it("settles on nothing when the writes are different constructions", () => {
    const project = projectOf(`
      declare class Client {}
      declare class OtherClient {}
      let cachedClient: unknown = null;
      function useIt(alt: boolean) {
        if (alt) {
          cachedClient = new OtherClient();
        } else {
          cachedClient = new Client();
        }
      }
    `);

    expect(settledText(project, "cachedClient")).toBe(null);
  });

  it("settles on nothing when every write is a null or undefined placeholder", () => {
    const project = projectOf(`
      let cachedClient: unknown = null;
      function reset() {
        cachedClient = undefined;
      }
    `);

    expect(settledText(project, "cachedClient")).toBe(null);
  });

  it("settles on nothing when a write is neither a placeholder nor a construction", () => {
    const project = projectOf(`
      declare const fallback: unknown;
      let cachedClient: unknown = null;
      function useIt() {
        cachedClient = fallback;
      }
    `);

    expect(settledText(project, "cachedClient")).toBe(null);
  });

  it("settles on nothing when a name is written with +=", () => {
    const project = projectOf(`
      let count = 0;
      function bump() {
        count += 1;
      }
    `);

    expect(settledText(project, "count")).toBe(null);
  });

  it("settles on nothing for a loop or `catch` variable written once more, which starts as a value no write states", () => {
    const project = projectOf(`
      declare const lines: string[];
      declare function wrap(error: unknown): Error;
      for (let line of lines) {
        line = line.trim();
      }
      try { lines.pop(); } catch (error) {
        error = wrap(error);
        throw error;
      }
    `);
    const declarations = project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .filter((declaration) =>
        ["line", "error"].includes(declaration.getName()),
      );

    expect(declarations).toHaveLength(2);
    for (const declaration of declarations) {
      expect(writesToBinding(declaration)).toEqual({
        values: [],
        inOrder: false,
      });
    }
  });
});

describe("writesToBinding", () => {
  it("still orders writes made directly in the module body", () => {
    const project = projectOf(`
      function later() { return "later"; }
      let handler = () => "first";
      handler = later;
    `);
    const { values, inOrder } = writesToBinding(bindingOf(project, "handler"));

    expect(inOrder).toBe(true);
    expect(values[values.length - 1]?.getText()).toBe("later");
  });
});
