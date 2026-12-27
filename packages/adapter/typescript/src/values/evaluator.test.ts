// Each test is one way production code writes a value, evaluated
// through the TypeScript lowering and rows. The fixture assigns the
// expression under test to `subject`.
import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createStrictTestProject, createTestProject } from "@suss/test-project";
import {
  constantOf,
  environmentPartsOf,
  force,
  hole,
  literalOf,
  literalsOf,
  piecesOf,
  takenOverUnread,
  type Value,
} from "@suss/values";

import { ResolutionStore } from "../facts/store.js";
import { evaluatedValue, parameterDefaults } from "./evaluator.js";

interface Fixture {
  readonly files?: Record<string, string>;
  readonly store?: boolean;
  /** Whether the project checks with strict null checks on. */
  readonly strict?: boolean;
  /** What the packs of a run declare as the environment, `process.env`. */
  readonly environment?: readonly string[];
}

function subjectOf(source: string, fixture: Fixture = {}): Value {
  const project = fixture.strict
    ? createStrictTestProject()
    : createTestProject();
  for (const [path, text] of Object.entries(fixture.files ?? {})) {
    project.createSourceFile(path, text);
  }
  const file = project.createSourceFile("/repo.ts", source);
  const initializer = (file.getFunction("load") ?? file)
    .getVariableDeclarationOrThrow("subject")
    .getInitializerOrThrow();
  const store =
    fixture.store === false
      ? undefined
      : new ResolutionStore([], fixture.environment);
  return evaluatedValue(initializer, store);
}

function literal(source: string, fixture?: Fixture): string | null {
  return literalOf(subjectOf(source, fixture));
}

function literalsIn(value: Value): string[] {
  return [...(literalsOf(value, 9) ?? [])].sort();
}

function constant(source: string, fixture?: Fixture) {
  return constantOf(subjectOf(source, fixture));
}

describe("literals and names", () => {
  it("reads every literal kind", () => {
    expect(literal(`export const subject = "/a";`)).toBe("/a");
    expect(constant("export const subject = 3;")).toBe(3);
    expect(constant("export const subject = true;")).toBe(true);
    expect(constant("export const subject = false;")).toBe(false);
    expect(constant("export const subject = null;")).toBe(null);
    expect(constant("export const subject = undefined;")).toBe(undefined);
  });

  it("reads a local name without a store", () => {
    expect(
      literal(`const base = "/v1"; export const subject = base + "/x";`, {
        store: false,
      }),
    ).toBe("/v1/x");
  });

  it("reads a template around a number", () => {
    expect(literal("const n = 2; export const subject = `/v${n}/x`;")).toBe(
      "/v2/x",
    );
  });

  it("names the hole after a parameter it cannot read", () => {
    const value = subjectOf(
      "declare const cfg: { stage: string }; export const subject = `/${cfg.stage}/x`;",
    );
    expect(piecesOf(value)).toEqual([
      { kind: "text", options: ["/"] },
      { kind: "hole", name: "stage", range: "one" },
      { kind: "text", options: ["/x"] },
    ]);
  });
});

describe("a read whose declared type is a few strings", () => {
  it("reads a string literal union, lower-cased", () => {
    const value = subjectOf(
      'declare const change: { op: "INSERT" | "DELETE" }; export const subject = `record.${change.op.toLowerCase()}`;',
    );
    expect(literalsOf(value, 16)).toEqual(["record.delete", "record.insert"]);
  });

  it("reads a string enum declared in another file, upper-cased", () => {
    const value = subjectOf(
      'import { Kind } from "./kinds"; declare const event: { kind: Kind }; export const subject = event.kind.toUpperCase();',
      {
        files: {
          "/kinds.ts": 'export enum Kind { A = "placed", B = "shipped" }',
        },
      },
    );
    expect(literalsOf(value, 16)).toEqual(["PLACED", "SHIPPED"]);
  });

  it("names the hole after the read when the union is wider than a set", () => {
    const members = Array.from({ length: 17 }, (_, i) => `"m${i}"`).join("|");
    const value = subjectOf(
      `declare const event: { metric: ${members} }; export const subject = event.metric;`,
    );
    expect(value).toEqual(hole("metric"));
  });

  it("reads a numeric enum member declared in a library", () => {
    expect(
      constant(
        'import { Status } from "codes"; export const subject = Status.NO_CONTENT;',
        {
          files: {
            "/node_modules/codes/index.d.ts":
              "export declare enum Status { OK = 200, NO_CONTENT = 204 }",
          },
        },
      ),
    ).toBe(204);
  });

  it("gives up on a union with a member that is not a string", () => {
    const value = subjectOf(
      'declare const event: { op?: "a" | "b" }; export const subject = event.op;',
      { strict: true },
    );
    expect(value).toEqual(hole("op"));
  });
});

describe("records and arrays", () => {
  it("reads a field through every way of spelling a key", () => {
    const source = `
      const key = "d";
      const extra = { e: "/e" };
      const c = "/c";
      const paths = { a: "/a", "b": "/b", c, [key]: "/d", 1: "/one", ...extra };
      export const subject = paths.a + paths.b + paths.c + paths.d + paths[1] + paths.e;
    `;
    expect(literal(source)).toBe("/a/b/c/d/one/e");
  });

  it("reads an element by index and a spread", () => {
    expect(
      literal(`
        const rest = ["/c"];
        const parts = ["/a", "/b", ...rest];
        export const subject = parts[0] + parts[2];
      `),
    ).toBe("/a/c");
  });

  it("leaves a property without an initializer out of the record", () => {
    expect(
      literal(`
        const paths = { get a() { return "/x"; }, b: "/b" };
        export const subject = paths.b;
      `),
    ).toBe("/b");
  });
});

describe("operators", () => {
  it("compares constants", () => {
    expect(constant("export const subject = 1 === 1;")).toBe(true);
    expect(constant("export const subject = 1 == 2;")).toBe(false);
    expect(constant("export const subject = 1 !== 1;")).toBe(false);
    expect(constant("export const subject = 1 != 2;")).toBe(true);
    expect(constant("export const subject = !true;")).toBe(false);
    expect(constant('export const subject = "a" === undefined;')).toBe(false);
    expect(constant("export const subject = null === undefined;")).toBe(false);
    expect(constant("export const subject = null == undefined;")).toBe(true);
    expect(constant('export const subject = "a" != null;')).toBe(true);
  });

  it("takes the resolvable side of a fallback", () => {
    expect(
      literal(`declare const x: string; export const subject = x ?? "/b";`),
    ).toBe("/b");
    expect(
      literal(`declare const x: string; export const subject = "/a" ?? x;`),
    ).toBe("/a");
    expect(
      literal(`declare const x: string; export const subject = x || "/b";`),
    ).toBe("/b");
  });

  it("folds a fallback whose both sides are known", () => {
    expect(literal(`export const subject = null ?? "/b";`)).toBe("/b");
    expect(literal(`export const subject = "/a" ?? "/b";`)).toBe("/a");
    expect(literal(`export const subject = "" || "/b";`)).toBe("/b");
    expect(literal(`export const subject = "/a" || "/b";`)).toBe("/a");
    expect(literal(`export const subject = true && "/b";`)).toBe("/b");
    expect(constant(`export const subject = false && "/b";`)).toBe(false);
  });

  it("reads a conditional as both arms", () => {
    const value = subjectOf(
      `declare const flag: boolean; export const subject = flag ? "/a" : "/b";`,
    );
    expect(piecesOf(value)).toEqual([{ kind: "text", options: ["/a", "/b"] }]);
  });

  it("does not read an arithmetic prefix or an assignment expression", () => {
    expect(subjectOf("export const subject = -1;").kind).toBe("hole");
    expect(subjectOf("let x = 1; export const subject = (x = 2);").kind).toBe(
      "hole",
    );
  });
});

describe("string and array methods", () => {
  it("reads toString and concat on a string", () => {
    expect(literal(`export const subject = "/a".toString();`)).toBe("/a");
    expect(literal(`export const subject = "/a".concat("/b", "/c");`)).toBe(
      "/a/b/c",
    );
  });

  it("reads toString on a number", () => {
    expect(literal("const n = 3; export const subject = n.toString();")).toBe(
      "3",
    );
  });

  it("reads String() as text", () => {
    expect(literal("export const subject = String(3);")).toBe("3");
    expect(literal("export const subject = String(3);", { store: false })).toBe(
      "3",
    );
  });

  it.each([
    ["null", "null", ""],
    ["undefined", "undefined", ""],
    ["true", "true", "true"],
    ["1.0", "1", "1"],
  ])(
    "writes %s into a string as JavaScript does, and leaves a missing one out of a join",
    (source, written, joined) => {
      const withV = (subject: string): string | null =>
        literal(`const v = ${source}; export const subject = ${subject};`);
      expect(withV("`/${v}`")).toBe(`/${written}`);
      expect(withV(`"/" + v`)).toBe(`/${written}`);
      expect(withV(`"/" + String(v)`)).toBe(`/${written}`);
      expect(withV(`"/".concat(v)`)).toBe(`/${written}`);
      expect(withV(`["", v].join("/")`)).toBe(`/${joined}`);
    },
  );

  it("encodes a literal and keeps the name of anything else", () => {
    expect(
      literal('export const subject = `/f/${encodeURIComponent("a/b")}`;'),
    ).toBe("/f/a%2Fb");
    expect(literal('export const subject = decodeURIComponent("a%2Fb");')).toBe(
      "a/b",
    );
    expect(
      piecesOf(
        subjectOf(
          "declare const id: string; export const subject = `/m/${encodeURIComponent(id)}`;",
        ),
      ),
    ).toEqual([
      { kind: "text", options: ["/m/"] },
      { kind: "hole", name: "id", range: "one" },
    ]);
  });

  it("leaves a call to a declaration without a body open", () => {
    const value = subjectOf(`
      declare function slug(s: string): string;
      declare const id: string;
      export const subject = \`/m/\${slug(id)}\`;
    `);
    expect(piecesOf(value)).toEqual([
      { kind: "text", options: ["/m/"] },
      { kind: "hole", name: "param", range: "one" },
    ]);
    expect(
      subjectOf(`
        function over(s: string): string;
        function over(s: number): string;
        function over(s: string | number): string { return "/x"; }
        export const subject = over("a");
      `).kind,
    ).not.toBe("constant");
  });

  it("sees a push through the name that joins", () => {
    expect(
      literal(`
        const parts = ["a"];
        parts.push("b");
        export const subject = parts.join("/");
      `),
    ).toBe("a/b");
  });

  it("reads concat on an array", () => {
    expect(
      literal(`
        const parts = ["a"].concat(["b"], ["c"]);
        export const subject = parts.join("/");
      `),
    ).toBe("a/b/c");
  });

  it("widens an array a loop pushes to", () => {
    const value = subjectOf(`
      declare const names: string[];
      const parts: string[] = ["a"];
      for (const name of names) {
        parts.push(name);
      }
      export const subject = parts.join("/");
    `);
    expect(value.kind).toBe("string");
    expect(piecesOf(value).some((piece) => piece.kind === "hole")).toBe(true);
  });
});

describe("path.join", () => {
  it("folds literal segments the way the library does", () => {
    expect(
      literal(`
        import { join } from "node:path";
        export const subject = join("/a/", "b", "../c");
      `),
    ).toBe("/a/c");
  });

  it("joins around a hole with a slash", () => {
    const value = subjectOf(`
      import path from "path";
      declare const dir: string;
      export const subject = path.join("/a", dir);
    `);
    expect(piecesOf(value)).toEqual([
      { kind: "text", options: ["/a/"] },
      { kind: "hole", name: "dir", range: "one" },
    ]);
  });

  it("does not read a join that is the project's own function", () => {
    expect(
      subjectOf(`
        function join(a: string, b: string): string { return a; }
        declare const x: string;
        export const subject = join(x, "b");
      `).kind,
    ).toBe("hole");
  });

  it("does not read a callee that is not a name", () => {
    expect(
      subjectOf(`
        declare const make: () => (a: string) => string;
        export const subject = make()("a");
      `).kind,
    ).toBe("hole");
    expect(
      subjectOf(`
        declare const make: () => { path: { join(a: string): string } };
        export const subject = make().path.join("a");
      `).kind,
    ).toBe("hole");
  });
});

describe("statements", () => {
  it("applies a compound assignment", () => {
    expect(literal(`let p = "/a"; p += "/b"; export const subject = p;`)).toBe(
      "/a/b",
    );
  });

  it("reads through if, else and switch", () => {
    const value = subjectOf(`
      declare const flag: boolean;
      declare const n: number;
      let p = "/a";
      if (flag) { p = "/b"; } else p = "/c";
      switch (n) {
        case 1: p += "/1"; break;
        default: p += "/d";
      }
      export const subject = p;
    `);
    expect(piecesOf(value)).toEqual([
      { kind: "text", options: ["/b", "/c"] },
      { kind: "text", options: ["/1", "/d"] },
    ]);
  });

  it("reads the statements of a function body before the expression", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/repo.ts",
      `
      export function load(names: string[], flag: boolean) {
        let prefix = "/a";
        if (flag) { prefix = "/b"; }
        const parts: string[] = [];
        for (const name of names) { parts.push(name); }
        return prefix + "/" + parts.join("/");
      }
      `,
    );
    const returned = file
      .getFunctionOrThrow("load")
      .getFirstDescendantByKindOrThrow(SyntaxKind.ReturnStatement)
      .getExpressionOrThrow();
    const value = evaluatedValue(returned, new ResolutionStore());
    expect(piecesOf(value)).toEqual([
      { kind: "text", options: ["/a", "/b"] },
      { kind: "text", options: ["/"] },
      { kind: "hole", name: "value", range: "any" },
    ]);
  });

  it("reads through a standalone block and a try", () => {
    expect(
      literal(`
        let p = "/a";
        { p = "/b"; }
        try { p += "/c"; } finally { p += "/d"; }
        export const subject = p;
      `),
    ).toBe("/b/c/d");
  });

  it.each([
    ["returns", `try { return "a"; } finally { return "b"; }`, ["b"]],
    [
      "returns on some paths",
      `try { return "a"; } finally { if (flag) { return "b"; } }`,
      ["a", "b"],
    ],
    [
      "returns after a throw",
      `try { throw new Error(); } finally { return "b"; }`,
      ["b"],
    ],
    [
      "returns a name the body sets",
      `let code = "a"; try { code = "b"; return code; } finally { return code; }`,
      ["b"],
    ],
    [
      "sets a name the body returned",
      `let code = "a"; try { return code; } finally { code = "b"; }`,
      ["a"],
    ],
    [
      "changes an object the body returned",
      `const sent = { code: "a" }; try { return sent.code; } finally { sent.code = "b"; }`,
      ["a"],
    ],
    [
      "returns inside another",
      `try { try { return "a"; } finally { return "b"; } } finally { return "c"; }`,
      ["c"],
    ],
    [
      "leaves a switch of its own",
      `try { return "a"; } finally { switch (flag) { case true: break; default: break; } }`,
      ["a"],
    ],
    [
      "leaves a labeled block of its own",
      `try { return "a"; } finally { cleanUp: { break cleanUp; } }`,
      ["a"],
    ],
  ])("gives what a function returns when its finally %s", (_, body, given) => {
    const value = subjectOf(`
      declare const input: boolean;
      function pick(flag: boolean) { ${body} }
      export const subject = pick(input);
    `);
    expect(literalsOf(value, 9)).toEqual(given);
  });

  it.each([
    ["a call", `try { load(); return "a"; } catch { return "b"; }`, ["a", "b"]],
    [
      "a constructor",
      `try { new URL(text); return "a"; } catch { return "b"; }`,
      ["a", "b"],
    ],
    [
      "a read, when there's no call",
      `try { const id = row.id; return "a"; } catch { return "b"; }`,
      ["a", "b"],
    ],
    [
      "a throw under a test",
      `try { if (flag) { throw new Error(); } return "a"; } catch { return "b"; }`,
      ["a", "b"],
    ],
    ["nothing", `try { return "a"; } catch { return "b"; }`, ["a"]],
    [
      "a throw alone",
      `try { throw new Error(); } catch { return "b"; }`,
      ["b"],
    ],
    [
      "a call in a function it makes",
      `try { const later = () => load(); return "a"; } catch { return "b"; }`,
      ["a"],
    ],
    [
      "a call before a name is set",
      `let code = "b"; try { load(); code = "a"; } catch {} return code;`,
      ["a", "b"],
    ],
    [
      "a call after a name is set",
      `let code = "b"; try { code = "a"; load(); } catch {} return code;`,
      ["a"],
    ],
    [
      "a call, and the catch throws again",
      `try { try { load(); return "a"; } catch (error) { throw error; } } catch { return "b"; }`,
      ["a", "b"],
    ],
    [
      "a call, and the catch gives its error a taken name",
      `const error = "b"; try { load(); return error; } catch (error) { return "c"; }`,
      ["b", "c"],
    ],
  ])("runs a catch after %s", (_, body, given) => {
    const value = subjectOf(`
      declare const input: boolean;
      declare const text: string;
      declare const row: { id: string };
      declare const load: () => void;
      function pick(flag: boolean) { ${body} }
      export const subject = pick(input);
    `);
    expect(literalsIn(value)).toEqual(given);
  });

  it.each([
    ["an object", 'const { a: b } = { a: "/x" };', "/x"],
    ["an object under a name", 'const o = { b: "/x" }; const { b } = o;', "/x"],
    ["an array", 'const [, b] = ["/x", "/y"];', "/y"],
    ["an array in an object", 'const { a: [b] } = { a: ["/x"] };', "/x"],
    ["a pattern with a default", 'const { b = "/z" } = { b: "/x" };', null],
    ["the rest of an object", 'const { a, ...b } = { a: "/x" };', null],
    ["a key it works out", 'const { [k]: b } = { a: "/x" };', null],
  ])("takes %s apart", (_name, source, expected) => {
    expect(
      literal(`declare const k: string;\n${source}\nexport const subject = b;`),
    ).toBe(expected);
  });

  it.each([
    ["shift", "l.shift();", "/b"],
    ["pop", "l.pop();", "/a"],
    ["reverse", "l.reverse();", null],
  ])(
    "reads the first entry of an array after %s",
    (_name, change, expected) => {
      expect(
        literal(
          `const l = ["/a", "/b"];\n${change}\nexport const subject = l[0];`,
        ),
      ).toBe(expected);
    },
  );

  it("combines a compound write to a field with what the field was", () => {
    expect(
      literal(
        'const o = { p: "/a" };\no.p += "/b";\nexport const subject = o.p;',
      ),
    ).toBe("/a/b");
  });

  it("reads destructured names as unknown", () => {
    const value = subjectOf(`
      declare const pair: { a: string; b: string[] };
      const { a } = pair;
      const [b] = pair.b;
      export const subject = a + b;
    `);
    expect(piecesOf(value)).toEqual([
      { kind: "hole", name: "a", range: "one" },
      { kind: "hole", name: "b", range: "one" },
    ]);
  });

  it("widens a name a nested function writes", () => {
    expect(
      subjectOf(`
        let p = "/a";
        function later() { p = "/b"; }
        export const subject = p;
      `).kind,
    ).toBe("hole");
    expect(
      subjectOf(`
        let n = 1;
        const bump = () => { n++; };
        export const subject = n;
      `).kind,
    ).toBe("hole");
    expect(
      piecesOf(
        subjectOf(`
          const parts = ["a"];
          const add = () => { parts.push("b"); };
          export const subject = parts.join("/");
        `),
      ),
    ).toEqual([{ kind: "hole", name: "value", range: "any" }]);
  });
});

describe("functions", () => {
  it("inlines a function with a block body", () => {
    expect(
      literal(`
        function route(p: string): string {
          const base = "/v1";
          return base + p;
        }
        export const subject = route("/x");
      `),
    ).toBe("/v1/x");
  });

  it("inlines an arrow with an expression body", () => {
    expect(
      literal(`
        const route = (p: string) => "/v1" + p;
        export const subject = route("/x");
      `),
    ).toBe("/v1/x");
  });

  it("takes a parameter default when the call leaves it out", () => {
    expect(
      literal(`
        const VERSION = "/v2";
        const route = (p: string, base = VERSION, tail = p) => base + p + tail;
        export const subject = route("/x");
      `),
    ).toBe("/v2/x/x");
    expect(
      literal(`
        const route = (p: string, base = "/v1") => base + p;
        export const subject = route("/x", "/v3");
      `),
    ).toBe("/v3/x");
  });

  it("reads the branch of a fallback from another file that can be read", () => {
    expect(
      literal(
        `
          import { API_PREFIX } from "./settings";
          export const subject = API_PREFIX + "/orders";
        `,
        {
          files: {
            "/settings.ts": [
              "declare function configuredPrefix(): string;",
              'export const API_PREFIX = configuredPrefix() || "/api";',
            ].join("\n"),
          },
        },
      ),
    ).toBe("/api/orders");
  });

  it("keeps both branches of a fallback when the first can be read but may be empty", () => {
    expect(
      literalsOf(
        subjectOf(
          `
            import { API_PREFIX } from "./settings";
            export const subject = API_PREFIX;
          `,
          {
            files: {
              "/settings.ts": [
                "declare const flags: { legacy: boolean };",
                "const LEGACY = flags.legacy ? '/v1' : '';",
                "function current(): string { return LEGACY; }",
                'export const API_PREFIX = current() || "/api";',
              ].join("\n"),
            },
          },
        ),
        10,
      )
        ?.slice()
        .sort(),
    ).toEqual(["", "/api", "/v1"]);
  });

  it("reads a function from another file", () => {
    expect(
      literal(
        `
          import { route } from "./routes";
          export const subject = route("/x");
        `,
        {
          files: {
            "/routes.ts": `export function route(p: string) { return "/v1" + p; }`,
          },
        },
      ),
    ).toBe("/v1/x");
  });

  it("reads an element of an array from another file", () => {
    expect(
      literal(
        `
          import { ROLES } from "./config";
          export const subject = "/" + ROLES[1];
        `,
        {
          files: {
            "/config.ts": `export const ROLES = ["admin", "editor"];`,
          },
        },
      ),
    ).toBe("/editor");
  });

  it("reads a call to a declared wrapper as the argument it passes through", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/routes.ts",
      `
      import { createRoute } from "@hono/zod-openapi";
      export const routes = { mint: createRoute({ method: "post", path: "/p" }) };
      `,
    );
    const file = project.createSourceFile(
      "/repo.ts",
      `
      import { routes } from "./routes.js";
      export const subject = routes.mint;
      `,
    );
    const store = new ResolutionStore([
      { module: "@hono/zod-openapi", name: "createRoute", argument: 0 },
    ]);
    const value = evaluatedValue(
      file.getVariableDeclarationOrThrow("subject").getInitializerOrThrow(),
      store,
    );
    expect(value.kind).toBe("record");
    expect(
      value.kind === "record" &&
        literalOf(force(value.fields.get("path")?.value ?? hole("path"))),
    ).toBe("/p");
  });

  it("keeps an object a function returns from inside an if", () => {
    const value = subjectOf(`
      declare const fresh: boolean;
      function options(flag: boolean) {
        if (flag) {
          return { method: "POST" };
        }
        return { method: "GET" };
      }
      export const subject = options(fresh);
    `);
    expect(
      value.kind === "record" &&
        literalsOf(value.fields.get("method")?.value ?? hole("method"), 4),
    ).toEqual(["GET", "POST"]);
  });

  it("reads a field of an object a call returns with the call's own arguments", () => {
    expect(
      literal(`
        function options(method: string) {
          return { method };
        }
        const other = options("GET");
        const made = options("PUT");
        export const subject = made.method;
      `),
    ).toBe("PUT");
  });

  it("fills a destructured parameter from the argument", () => {
    expect(
      literal(`
        function route({ prefix }: { prefix: string }): string {
          return \`\${prefix}/items\`;
        }
        export const subject = route({ prefix: "/api" });
      `),
    ).toBe("/api/items");
  });

  it("fills a renamed destructured parameter", () => {
    expect(
      literal(`
        function route({ prefix: p }: { prefix: string }): string { return p; }
        export const subject = route({ prefix: "/x" });
      `),
    ).toBe("/x");
  });

  it("fills a nested destructured parameter", () => {
    expect(
      literal(`
        function route({ opts: { prefix } }: { opts: { prefix: string } }) {
          return prefix;
        }
        export const subject = route({ opts: { prefix: "/deep" } });
      `),
    ).toBe("/deep");
  });

  it("takes the element default when the property is absent", () => {
    expect(
      literal(`
        function route({ prefix = "/" }: { prefix?: string }): string {
          return prefix;
        }
        export const subject = route({});
      `),
    ).toBe("/");
  });

  it("reads a destructured name off the pattern's default when the call passes nothing", () => {
    expect(
      literal(`
        function route({ prefix, ...rest }: { prefix?: string } = { prefix: "/v1" }): string {
          return prefix ?? "/";
        }
        export const subject = route();
      `),
    ).toBe("/v1");
  });

  it.each([
    ["a property", "{ path = DEFAULT }", "path"],
    ["a renamed property", "{ url: path = DEFAULT }", "path"],
    ["a nested property", "{ options: { path = DEFAULT } }", "path"],
    ["a position", "[path = DEFAULT]", "path"],
    ["an object", "{ options = { path: DEFAULT } }", "options.path"],
  ])("leaves %s a caller can pass unknown", (_, pattern, read) => {
    const file = createTestProject().createSourceFile(
      "/repo.ts",
      `
        const DEFAULT = "/default";
        export const load = (${pattern}: any) => ${read};
      `,
    );
    const load = file
      .getVariableDeclarationOrThrow("load")
      .getInitializerIfKindOrThrow(SyntaxKind.ArrowFunction);

    expect(evaluatedValue(load.getBody(), new ResolutionStore()).kind).toBe(
      "hole",
    );
  });

  it("leaves a destructured parameter unknown when the argument is not an object", () => {
    expect(
      subjectOf(`
        declare const options: { prefix: string };
        function route({ prefix }: { prefix: string }): string { return prefix; }
        export const subject = route(options);
      `).kind,
    ).toBe("hole");
  });

  it("reads a destructured parameter out of its own argument", () => {
    expect(
      literal(`
        function route({ prefix }: { prefix: string }, suffix: string): string {
          return prefix + suffix;
        }
        export const subject = route({ prefix: "/api" }, "/items");
      `),
    ).toBe("/api/items");
  });

  it("reads a plain parameter that a pattern of two shifted", () => {
    expect(
      literal(`
        type Options = { prefix: string; method: string };
        function route({ prefix, method }: Options, suffix: string): string {
          return method + " " + prefix + suffix;
        }
        export const subject = route({ prefix: "/api", method: "GET" }, "/items");
      `),
    ).toBe("GET /api/items");
  });

  it("reads a constructed value as unknown", () => {
    expect(subjectOf(`export const subject = new URL("/a");`).kind).toBe(
      "hole",
    );
  });

  it("follows a callee read out of an array through the store", () => {
    expect(
      literal(`
        const routes = [(p: string) => "/v1" + p];
        export const subject = routes[0]("/x");
      `),
    ).toBe("/v1/x");
  });

  it("reads a call through a comma expression as unknown", () => {
    expect(
      subjectOf(`
        const route = (p: string) => "/v1" + p;
        export const subject = (0, route)("/x");
      `).kind,
    ).toBe("hole");
  });

  it("loses an array a callback handed to an unknown call can reach", () => {
    expect(
      piecesOf(
        subjectOf(`
          import { register } from "./registry";
          const parts = ["a"];
          register((x: string) => {
            const entry = { key: x };
            parts.push(entry.key);
          });
          export const subject = parts.join("/");
        `),
      ),
    ).toEqual([{ kind: "hole", name: "value", range: "any" }]);
  });

  it("leaves a call as a hole without a store", () => {
    expect(
      subjectOf(
        `
          function route() { return "/a"; }
          export const subject = route();
        `,
        { store: false },
      ).kind,
    ).toBe("hole");
  });

  it("leaves an imported function read as a value as a hole", () => {
    expect(
      subjectOf(
        `
          import { route } from "./routes";
          export const subject = route;
        `,
        {
          files: {
            "/routes.ts": `export function route() { return "/a"; }`,
          },
        },
      ).kind,
    ).toBe("hole");
  });
});

/** What the one call to `send` is given. */
function givenToSend(source: string): readonly string[] | null {
  const file = createTestProject().createSourceFile(
    "/repo.ts",
    `declare const flag: boolean;
     declare const rows: any;
     declare function send(url: unknown): void;
     ${source}`,
  );
  const [url] = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText() === "send")
    .flatMap((call) => call.getArguments());
  if (url === undefined) {
    throw new Error("the source sends nothing");
  }
  return literalsOf(evaluatedValue(url, new ResolutionStore()), 16);
}

describe("a variable written more than once", () => {
  /** What `send` is given in a function nobody calls. */
  const sent = (body: string): readonly string[] | null =>
    givenToSend(`function go() { ${body} }`);

  it.each([
    [
      'let path = ""; if (flag) { path = "/a"; } else { path = "/b"; } send(path);',
      ["/a", "/b"],
    ],
    ['let path = "/a"; if (false) { path = rows[0]; } send(path);', ["/a"]],
    ['let path = "/a"; path += "/b"; send(path);', ["/a/b"]],
    [
      'let parts = ["a"]; parts = ["b"]; parts.push("c"); send(parts.join("/"));',
      ["b/c"],
    ],
    [
      'let found: any = {}; found = {}; found.path = "/a"; send(found.path);',
      ["/a"],
    ],
    ['let path = "/a"; send(path); path = rows[0];', ["/a"]],
  ])("reads what %s sends", (body, paths) => {
    expect(sent(body)).toEqual(paths);
  });

  it.each([
    'let path = "/a"; for (path of rows) { send(path); }',
    'let path = "/a"; for (path in rows) { send(path); }',
    'let path = "/a"; for (path = rows.next(); path; ) { send(path); }',
    'let path = "/a"; [path] = rows; send(path);',
    'let path = "/a"; ({ path } = rows); send(path);',
    'let path = "/a"; const reset = () => { path = rows[0]; }; reset(); send(path);',
    'let path = "/a"; flag && (path = rows[0]); send(path);',
    "let at = 0; at++; send(`/${at}`);",
  ])("isn't sure what %s sends", (body) => {
    expect(sent(body)).toBeNull();
  });

  it.each([
    "for (path of rows) {} send(path);",
    "for (const path of rows) { send(path); }",
    "for (const [one, path] of rows) { send(path); }",
    "for (const path in rows) { send(path); }",
    "for (let path = rows.next(); ; path = rows.next()) { send(path); }",
    "for (; ; path = rows.next()) { send(path); }",
    "if ((path = rows.next())) { send(path); }",
    "while ((path = rows.next())) { send(path); }",
    "rows.push((path = rows.next())); send(path);",
    "one = path = rows.next(); send(path);",
    "[one, path] = rows; send(path);",
    "{ const path = rows.next(); send(path); }",
    "{ const { path } = rows; send(path); }",
    "try { rows.next(); } catch (path) { send(path); }",
    "rows.map((path: any) => send(path));",
    "{ class path {} send(path); }",
    "path++; send(path);",
    "out: { path = rows.next(); } send(path);",
  ])("doesn't take the value from above after %s", (form) => {
    expect(sent(`let one: any; let path: any = "/a"; ${form}`)).toBeNull();
    expect(
      givenToSend(
        `let one: any; let path: any = "/a"; function go() { ${form} }`,
      ),
    ).toBeNull();
  });

  it.each([
    "for (const path of rows) {} send(path);",
    "{ const path = rows.next(); } send(path);",
    "path ??= rows.next(); send(path);",
  ])("still has the value from above after %s", (form) => {
    expect(sent(`let path: any = "/a"; ${form}`)).toEqual(["/a"]);
  });
});

describe("a field of a name that may have several objects", () => {
  const read =
    'let conf: any = { url: "/a" }; const go = () => send(conf.url);';

  it.each([
    `${read} const load = () => ({ url: "/b" }); function start() { conf = load(); }`,
    `${read} function start() { conf = rows[0]; }`,
    `${read} function start(given: any) { conf = given; }`,
    'function go(conf: any) { send(conf.url); } go({ url: "/a" }); go(rows[0]);',
  ])("isn't settled in %s", (source) => {
    expect(givenToSend(source)).toBeNull();
  });

  it("is read when the only other value of the name is null", () => {
    const source = `let conf: any = null;
      function start() { conf = { url: "/a" }; }
      function go() { send(conf.url); }`;
    expect(givenToSend(source)).toEqual(["/a"]);
  });
});

describe("a variable of an inner block with the text of another", () => {
  it.each([
    ['const path = "/a"; if (flag) { const path = "/b"; send(path); }', ["/b"]],
    [
      'const path = "/a"; if (flag) { const path = "/b"; rows.add(path); } send(path);',
      ["/a"],
    ],
    [
      'const path = "/a"; { const path = "/b"; { const path = "/c"; } send(path); }',
      ["/b"],
    ],
    [
      'const path = "/a"; if (flag) { const path = "/b"; rows.forEach(() => send(path)); }',
      ["/b"],
    ],
    [
      'const path = "/a"; if (flag) { const path = "/b"; rows.add(path); } rows.forEach(() => send(path));',
      ["/a"],
    ],
    [
      'const path = "/a"; if (flag) { const path = "/b"; rows.forEach(() => { const path = "/c"; send(path); }); }',
      ["/c"],
    ],
    [
      'const path = "/a"; if (flag) { const path = "/b"; rows.forEach(() => { { var path = "/c"; } send(path); }); }',
      ["/c"],
    ],
  ])("reads what %s sends", (body, paths) => {
    expect(givenToSend(`function go() { ${body} }`)).toEqual(paths);
  });

  it.each([
    'const path = "/a"; for (const path of rows) { send(path); }',
    'const path = "/a"; try { rows.load(); } catch (path) { send(path); }',
    'const path = "/a"; if (flag) { const { path } = rows; send(path); }',
    'const path = "/a"; rows.forEach(() => { for (const path of rows) { send(path); } });',
    'const path = "/a"; for (const path of rows) { rows.forEach(() => send(path)); }',
    'const path = "/a"; if (flag) { const path = "/b"; rows.forEach((path: any) => send(path)); }',
  ])("doesn't read %s as the outer one", (body) => {
    expect(givenToSend(`function go() { ${body} }`)).toBeNull();
  });

  it("sees what a callback does to a list an inner block declares", () => {
    const body = `if (flag) {
      const parts = ["a"];
      rows.forEach(() => { parts.push(rows[0]); });
      send(parts.join("/"));
    }`;
    expect(givenToSend(`function go() { ${body} }`)).toBeNull();
  });
});

describe("a parameter its own function writes again", () => {
  /** What `send` is given, in a function its one caller passes "/orders". */
  const sent = (
    body: string,
    caller = 'fetchFrom("/orders");',
  ): readonly string[] | null =>
    givenToSend(`function fetchFrom(url: any) { ${body} } ${caller}`);

  it.each([
    ['send(url); url = "/carts";', ["/orders"]],
    ['url = "/carts"; send(url);', ["/carts"]],
    ['url = url + "/1"; send(url);', ["/orders/1"]],
    ['url = url || "/carts"; send(url);', ["/orders"]],
    ['url ??= "/carts"; send(url);', ["/orders"]],
    ['if (url === undefined) { url = "/carts"; } send(url);', ["/orders"]],
    [
      'if (!url) { url = "/carts"; } rows.forEach(() => { send(url); });',
      ["/orders"],
    ],
    ['url = "/carts"; rows.forEach(() => { send(url); });', ["/carts"]],
    ['url = "/carts"; const nobodyCalls = () => { send(url); };', ["/carts"]],
  ])("reads what %s sends", (body, paths) => {
    expect(sent(body)).toEqual(paths);
  });

  it.each([
    'if (!url) { url = "/carts"; } send(url);',
    'if (!url) { url = "/carts"; } rows.forEach(() => { send(url); });',
  ])("doesn't take %s to send the default when nobody calls it", (body) => {
    expect(sent(body, "")).toBeNull();
  });

  it.each([
    'if (flag) { url = "/carts"; } send(url);',
    "[url] = rows; send(url);",
    "for (url of rows) { send(url); }",
    'flag && (url = "/carts"); send(url);',
    'rows.forEach(() => { url = "/carts"; }); send(url);',
    "const go = () => { send(url); }; url = rows; go();",
  ])("doesn't take %s to send what the caller passed", (body) => {
    expect(sent(body)).toBeNull();
  });
});

describe("a parameter its callers fill", () => {
  /** What `send` is given inside `pick`, with `callers` written beside it. */
  function sent(callers: string): Value {
    const file = createTestProject().createSourceFile(
      "/repo.ts",
      `declare const request: { code: string };
       declare function send(code: string): void;
       const CLOSED = "closed";
       function pick(code: string) { send(code); }
       function relay(n: string) { pick(n); }
       ${callers}`,
    );
    const [code] = file
      .getFunctionOrThrow("pick")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getText() === "send")
      .flatMap((call) => call.getArguments());
    if (code === undefined) {
      throw new Error("the source sends nothing");
    }
    return evaluatedValue(code, new ResolutionStore());
  }

  it("reads a hole when one caller passes a value nothing settles", () => {
    expect(sent('pick(request.code); pick("closed");').kind).toBe("hole");
  });

  it("reads a hole when a caller further out passes a value nothing settles", () => {
    expect(sent('relay(request.code); pick("closed");').kind).toBe("hole");
  });

  it("reads the literal when both callers pass the same one", () => {
    expect(literalOf(sent("pick(CLOSED); pick(CLOSED);"))).toBe("closed");
  });

  it("reads the literal through a caller that passes on its own parameter", () => {
    expect(literalOf(sent('relay("closed");'))).toBe("closed");
  });
});

describe("what a parameter takes when a caller passes nothing", () => {
  it("reads a default beside a parameter and inside a destructure, and quotes one worked out at run time", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/send.ts",
      `export function send(url: string, method = "GET", { retries = 3, at = Date.now() } = {}, body?: string) {}`,
    );
    const send = file.getFunctionOrThrow("send");

    expect(
      Object.fromEntries(parameterDefaults(send, new ResolutionStore())),
    ).toEqual({
      method: { type: "literal", value: "GET" },
      retries: { type: "literal", value: 3 },
      at: { type: "unresolved", sourceText: "Date.now()" },
    });
  });

  it("quotes a default that only falls back to a literal, written there or in a function", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/title.ts",
      [
        'const usualTheme = () => process.env.THEME ?? "light";',
        'const usualFormat = () => "html";',
        'export function title(theme = process.env.THEME || "light", other = usualTheme(), format = usualFormat()) {}',
      ].join("\n"),
    );
    const title = file.getFunctionOrThrow("title");

    expect(
      Object.fromEntries(parameterDefaults(title, new ResolutionStore())),
    ).toEqual({
      theme: { type: "unresolved", sourceText: 'process.env.THEME || "light"' },
      other: { type: "unresolved", sourceText: "usualTheme()" },
      format: { type: "literal", value: "html" },
    });
  });
});

describe("a part of a path that is an environment variable", () => {
  const parts = (source: string, files: Record<string, string> = {}) =>
    environmentPartsOf(
      subjectOf(source, {
        files,
        environment: ["process.env", "import.meta.env"],
      }),
    );

  it.each([
    ["a member", "", "process.env.AREA"],
    ["a member by a string", "", 'process.env["AREA"]'],
    ["a key worked out", "declare const key: string;", "process.env[key]"],
    ["Vite's environment", "", "import.meta.env.AREA"],
    ["an assertion", "", "(process.env.AREA as string)"],
    ["a non-null assertion", "", "process.env.AREA!"],
    ["a constant", "const AREA = process.env.AREA;", "AREA"],
    ["a property taken apart", "const { AREA } = process.env;", "AREA"],
    ["a name for the environment", "const env = process.env;", "env.AREA"],
    [
      "a field of a config object",
      "const config = { AREA: process.env.AREA };",
      "config.AREA",
    ],
    [
      "a function that returns it",
      "function area() { return process.env.AREA; }",
      "area()",
    ],
    [
      "a branch",
      'declare const inside: boolean;\nconst AREA = inside ? process.env.AREA : "x";',
      "AREA",
    ],
    ["lower case", "const AREA = process.env.AREA?.toLowerCase();", "AREA"],
  ])(
    "is known as one through %s, in a function or outside it",
    (_, before, read) => {
      const subject = `const subject = \`/api/\${${read}}/orders\`;`;

      expect(parts(`${before}\n${subject}`)).toHaveLength(1);
      expect(
        parts(`${before}\nexport function load() { ${subject} }`),
      ).toHaveLength(1);
    },
  );

  it.each([
    ["{ config }", "config.area", "AREA"],
    ["{ AREA }", "AREA", "AREA"],
    ["{ ZONE }", "ZONE", "ZONE"],
    ["area", "area", "area"],
    ["* as all", "all.AREA", "AREA"],
  ])(
    "is known as one from another file, imported as %s",
    (imported, read, name) => {
      expect(
        parts(
          `import ${imported} from "./config";\nexport function load() { const subject = "/api/" + ${read} + "/orders"; }`,
          {
            "/config.ts":
              "export const config = { area: process.env.AREA };\nexport const AREA = process.env.AREA;\nexport const { ZONE } = process.env;\nexport default process.env.AREA;",
          },
        ),
      ).toEqual([name]);
    },
  );

  it.each([
    ["env = process.env", ""],
    ["env: NodeJS.ProcessEnv", "load(process.env);"],
  ])("is known as one off the parameter %s", (parameter, call) => {
    expect(
      parts(
        `export function load(${parameter}) { const subject = \`/api/\${env.AREA}/orders\`; }\n${call}`,
      ),
    ).toEqual(["AREA"]);
  });

  it.each([
    ["a parameter", "", "id"],
    ["a member of something else", "declare const env: any;", "env.AREA"],
    ["a number", "const SHARD = Number(process.env.SHARD);", "SHARD"],
    [
      "text with its slashes escaped",
      "const AREA = encodeURIComponent(process.env.AREA!);",
      "AREA",
    ],
  ])("isn't one for %s", (_, before, read) => {
    expect(
      parts(
        `${before}\nexport function load(id: string) { const subject = \`/api/\${${read}}/orders\`; }`,
      ),
    ).toEqual([]);
  });
});

describe("a string built from a fallback's default over a value that did not read", () => {
  it("keeps the mark the default has, written in place or through a name", () => {
    expect(
      takenOverUnread(
        subjectOf(
          'export const subject = `${process.env.API_URL ?? ""}/orders`;',
        ),
      ),
    ).toBe(true);
    expect(
      takenOverUnread(
        subjectOf(
          'const base = process.env.API_URL || "";\nexport const subject = base + "/orders";',
        ),
      ),
    ).toBe(true);
  });

  it.each([
    ["an unread object", 'const { AREA = "eu" } = process.env;'],
    ["a renamed property", 'const { AREA: area = "eu" } = process.env;'],
    ["a pattern in a pattern", 'const { env: { AREA = "eu" } } = process;'],
  ])("keeps the mark for the default in a pattern: %s", (_, pattern) => {
    const name = pattern.includes("area") ? "area" : "AREA";
    const value = subjectOf(
      `${pattern}\nexport function read() { return ${name}; }\nexport const subject = \`/\${read()}/orders\`;`,
    );
    expect([literalOf(value), takenOverUnread(value)]).toEqual([
      "/eu/orders",
      true,
    ]);
  });

  it("has no mark when the object in a pattern leaves the property out", () => {
    const value = subjectOf(
      'const settings = { port: 80 };\nconst { area = "eu" } = settings;\nexport function read() { return area; }\nexport const subject = `/${read()}/orders`;',
    );
    expect([literalOf(value), takenOverUnread(value)]).toEqual([
      "/eu/orders",
      false,
    ]);
  });

  it("has no mark when every part of it reads", () => {
    expect(
      takenOverUnread(
        subjectOf(
          'const base = "/api";\nexport const subject = `${base}/orders`;',
        ),
      ),
    ).toBe(false);
  });
});
