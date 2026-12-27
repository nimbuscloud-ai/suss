import {
  type ArrowFunction,
  Node,
  Project,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { describe, expect, it } from "vitest";

import { profileEvaluation } from "@suss/datalog";
import { createTestProject, testCompilerOptions } from "@suss/test-project";

import {
  callersOf,
  createDependencySink,
  withDependencySink,
} from "../depTracking.js";
import { NO_RUNTIME_SPELLINGS, nodeId } from "./extract.js";
import { ResolutionStore } from "./store.js";

function projectOf(files: Record<string, string>): Project {
  const project = createTestProject();
  for (const [path, contents] of Object.entries(files)) {
    project.createSourceFile(path, contents);
  }
  return project;
}

function exportValue(project: Project, file: string, name: string): Node {
  const sourceFile = project.getSourceFileOrThrow(file);
  for (const varDecl of sourceFile.getVariableDeclarations()) {
    if (varDecl.getName() === name) {
      const init = varDecl.getInitializer();
      if (init !== undefined) {
        return init;
      }
    }
  }
  throw new Error(`No exported const ${name} in ${file}`);
}

/** The first parameter of a function declared, or written as an arrow, under `name`. */
function firstParameterOf(project: Project, file: string, name: string): Node {
  const sourceFile = project.getSourceFileOrThrow(file);
  const declared = sourceFile.getFunction(name);
  const written = sourceFile.getVariableDeclaration(name)?.getInitializer() as
    | ArrowFunction
    | undefined;
  const parameter = (declared ?? written)?.getParameters()[0];
  if (parameter === undefined) {
    throw new Error(`No first parameter on ${name} in ${file}`);
  }
  return parameter;
}

function resolvedBody(store: ResolutionStore, value: Node): string | null {
  const resolved = store.resolveCallable(value);
  return resolved === null ? null : resolved.getText().replace(/\s+/g, " ");
}

/** A tracing library whose `wrapHandler` hands back the handler it was given. */
const TRACING_WRAPPER = {
  module: "@acme/tracing",
  name: "wrapHandler",
  argument: 0,
};

/** The same library's `traced`, which returns the function that does the wrapping. */
const CURRIED_WRAPPER = {
  module: "@acme/tracing",
  name: "traced",
  argument: 0,
  curried: true,
} as const;

/** The library installed, with `declarations` as its types. */
function tracingInstalled(declarations: string): Record<string, string> {
  return {
    "/node_modules/@acme/tracing/package.json": JSON.stringify({
      name: "@acme/tracing",
      version: "1.0.0",
      types: "index.d.ts",
    }),
    "/node_modules/@acme/tracing/index.d.ts": declarations,
  };
}

/** What `/mod.ts`'s `handler` comes down to when the tracing wrapper is declared. */
function wrappedHandler(files: Record<string, string>): string | null {
  const project = projectOf(files);
  return resolvedBody(
    new ResolutionStore([TRACING_WRAPPER, CURRIED_WRAPPER]),
    exportValue(project, "/mod.ts", "handler"),
  );
}

describe("resolveCallable", () => {
  it("resolves a direct function to itself", () => {
    const project = projectOf({
      "/mod.ts": `export const handler = async () => "direct";`,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"direct"');
  });

  it("follows an alias chain", () => {
    const project = projectOf({
      "/mod.ts": `
        const inner = async () => "aliased";
        const middle = inner;
        export const handler = middle;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"aliased"');
  });

  it("follows an import to the function in the other file", () => {
    const project = projectOf({
      "/impl.ts": `export const realHandler = async () => "from impl";`,
      "/mod.ts": `
        import { realHandler } from "./impl";
        export const handler = realHandler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("from impl");
  });

  it("unwraps a local wrapper factory with no configuration", () => {
    const project = projectOf({
      "/mod.ts": `
        function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => {
            return fn(event);
          };
        }
        const inner = async (event: unknown) => "wrapped";
        export const handler = withAuth(inner);
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"wrapped"');
  });

  it("unwraps a factory that takes config before the handler", () => {
    const project = projectOf({
      "/mod.ts": `
        function withInstrumentation(
          config: Record<string, unknown>,
          fn: (event: unknown) => Promise<unknown>,
        ) {
          return async (event: unknown) => {
            return fn(event);
          };
        }
        export const handler = withInstrumentation(
          { name: "channel" },
          async (event: unknown) => "instrumented",
        );
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"instrumented"');
  });

  it("unwraps a static class method factory", () => {
    const project = projectOf({
      "/mod.ts": `
        class Handlers {
          static withAuth(fn: (event: unknown) => Promise<unknown>) {
            return async (event: unknown) => {
              return fn(event);
            };
          }
        }
        const inner = async (event: unknown) => "protected";
        export const handler = Handlers.withAuth(inner);
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"protected"');
  });

  it("unwraps two stacked wrappers", () => {
    const project = projectOf({
      "/mod.ts": `
        function withLogging(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => fn(event);
        }
        function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => fn(event);
        }
        const inner = async (event: unknown) => "twice wrapped";
        export const handler = withAuth(withLogging(inner));
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"twice wrapped"');
  });

  it("unwraps a wrapper imported from another file", () => {
    const project = projectOf({
      "/wrap.ts": `
        export function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => {
            return fn(event);
          };
        }
      `,
      "/mod.ts": `
        import { withAuth } from "./wrap";
        export const handler = withAuth(async () => "cross-file wrap");
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("cross-file wrap");
  });

  // The walk from what the wrapper returns has to leave the wrapper and
  // come back to the function written inside it.
  it.each([
    ["set on each call", "kept = () => fn(); return kept;"],
    ["set on the first call", "if (!kept) { kept = () => fn(); } return kept;"],
    ["set by another function", "keep(() => fn()); return kept;"],
  ])(
    "unwraps a wrapper that returns a variable of the module, %s",
    (_when, body) => {
      const project = projectOf({
        "/mod.ts": `
        type Run = () => string;
        let kept: Run | undefined;
        function keep(made: Run) { kept = made; }
        function wrap(fn: Run): Run { ${body} }
        const inner = () => "kept outside";
        export const handler = wrap(inner);
      `,
      });
      const store = new ResolutionStore();

      expect(
        resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
      ).toContain('"kept outside"');
    },
  );

  it("unwraps a declared wrapper it cannot see into", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          import * as Tracing from "@acme/tracing";
          export const handler = Tracing.wrapHandler(async () => "wrapped");
        `,
      }),
    ).toContain("wrapped");
  });

  it("unwraps a declared wrapper whatever the namespace import is called", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          import * as Monitoring from "@acme/tracing";
          export const handler = Monitoring.wrapHandler(async () => "renamed namespace");
        `,
      }),
    ).toContain("renamed namespace");
  });

  it("unwraps a declared wrapper imported under another name", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          import { wrapHandler as withTracing } from "@acme/tracing";
          export const handler = withTracing(async () => "renamed import");
        `,
      }),
    ).toContain("renamed import");
  });

  it.each([
    [
      "in place",
      `import { traced } from "@acme/tracing";
       export const handler = traced({ name: "orders" })(async () => "handled");`,
    ],
    [
      "through a name for what it returned",
      `import { traced } from "@acme/tracing";
       const wrap = traced({ name: "orders" });
       export const handler = wrap(async () => "handled");`,
    ],
    [
      "around another wrapper",
      `import { traced, wrapHandler } from "@acme/tracing";
       const wrap = traced({ name: "orders" });
       export const handler = wrap(wrapHandler(traced()(async () => "handled")));`,
    ],
    [
      "after a require",
      `const { traced } = require("@acme/tracing");
       export const handler = traced()(async () => "handled");`,
    ],
  ])("unwraps a call of what a curried wrapper returned, %s", (_, source) => {
    expect(wrappedHandler({ "/mod.ts": source })).toContain("handled");
  });

  it("ignores a local object spelled like a declared wrapper when nothing imported the library", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          const Tracing = { wrapHandler: (fn: unknown) => "not a function" };
          export const handler = Tracing.wrapHandler(async () => "local shape");
        `,
      }),
    ).toBeNull();
  });

  it("takes a declared wrapper imported by subpath", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          import * as Tracing from "@acme/tracing/esm";
          export const handler = Tracing.wrapHandler(async () => "subpath");
        `,
      }),
    ).toContain("subpath");
  });

  it("takes a declared wrapper re-exported through a project barrel", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled("export function wrapHandler<T>(handler: T): T;"),
        "/tracing.ts": `export * from "@acme/tracing";`,
        "/mod.ts": `
          import * as Tracing from "./tracing";
          export const handler = Tracing.wrapHandler(async () => "via barrel");
        `,
      }),
    ).toContain("via barrel");
  });

  it("takes a declared wrapper brought in with import equals", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled("export function wrapHandler<T>(handler: T): T;"),
        "/mod.ts": `
          import Tracing = require("@acme/tracing");
          export const handler = Tracing.wrapHandler(async () => "import equals");
        `,
      }),
    ).toContain("import equals");
  });

  it("takes a declared wrapper off a default import whose types are not installed", () => {
    expect(
      wrappedHandler({
        "/mod.ts": `
          import Tracing from "@acme/tracing";
          export const handler = Tracing.wrapHandler(async () => "untyped default");
        `,
      }),
    ).toContain("untyped default");
  });

  it("takes a declared wrapper off a default import of a module written with export =", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled(`
          declare namespace Tracing {
            function wrapHandler<T>(handler: T): T;
          }
          export = Tracing;
        `),
        "/mod.ts": `
          import Tracing from "@acme/tracing";
          export const handler = Tracing.wrapHandler(async () => "default import");
        `,
      }),
    ).toContain("default import");
  });

  it("ignores a local function a barrel re-exports beside the library", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled("export function somethingElse<T>(handler: T): T;"),
        "/local.ts": `
          export const wrapHandler = (fn: unknown) => async () => "local";
        `,
        "/barrel.ts": `
          export * from "@acme/tracing";
          export * from "./local";
        `,
        "/mod.ts": `
          import { wrapHandler } from "./barrel";
          export const handler = wrapHandler(async () => "inner");
        `,
      }),
    ).toBeNull();
  });

  it("ignores a local object annotated with the library's own type", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled(`
          export interface Wrapper {
            wrapHandler(fn: unknown): unknown;
          }
        `),
        "/local.ts": `
          import type { Wrapper } from "@acme/tracing";
          export const Tracing: Wrapper = {
            wrapHandler: (fn: unknown) => async () => "local",
          };
        `,
        "/mod.ts": `
          import { Tracing } from "./local";
          export const handler = Tracing.wrapHandler(async () => "inner");
        `,
      }),
    ).toBeNull();
  });

  it("takes a wrapper whose types ship separately, through a barrel", () => {
    const project = projectOf({
      "/node_modules/tracing-js/package.json": JSON.stringify({
        name: "tracing-js",
        version: "1.0.0",
      }),
      "/node_modules/@types/tracing-js/package.json": JSON.stringify({
        name: "@types/tracing-js",
        version: "1.0.0",
        types: "index.d.ts",
      }),
      "/node_modules/@types/tracing-js/index.d.ts": `
        export function wrapHandler<T>(handler: T): T;
      `,
      "/barrel.ts": `export * from "tracing-js";`,
      "/mod.ts": `
        import { wrapHandler } from "./barrel";
        export const handler = wrapHandler(async () => "typed elsewhere");
      `,
    });
    const store = new ResolutionStore([
      { ...TRACING_WRAPPER, module: "tracing-js" },
    ]);

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("typed elsewhere");
  });

  it("takes a wrapper a package declares as a global", () => {
    expect(
      wrappedHandler({
        ...tracingInstalled(`
          declare global {
            function wrapHandler<T>(handler: T): T;
          }
          export {};
        `),
        "/mod.ts": `
          import "@acme/tracing";
          export const handler = wrapHandler(async () => "global wrapper");
        `,
      }),
    ).toContain("global wrapper");
  });

  it("follows .bind to the bound method", () => {
    const project = projectOf({
      "/mod.ts": `
        class Handler {
          async handle(event: unknown) {
            return "bound method";
          }
        }
        const instance = new Handler();
        export const handler = instance.handle.bind(instance);
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("bound method");
  });

  it("unwraps a wrapper reached through a namespace import", () => {
    const project = projectOf({
      "/wrap.ts": `
        export function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => {
            return fn(event);
          };
        }
      `,
      "/mod.ts": `
        import * as w from "./wrap";
        export const handler = w.withAuth(async () => "namespace wrap");
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("namespace wrap");
  });

  it("resolves a default export that wraps a function", () => {
    const project = projectOf({
      "/mod.ts": `
        function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => fn(event);
        }
        const inner = async () => "default wrapped";
        export default withAuth(inner);
      `,
    });
    const store = new ResolutionStore();
    const value = project
      .getSourceFileOrThrow("/mod.ts")
      .getExportAssignmentOrThrow(() => true)
      .getExpression();

    expect(resolvedBody(store, value)).toContain("default wrapped");
  });

  it("follows a re-export of an already wrapped export", () => {
    const project = projectOf({
      "/impl.ts": `
        function withAuth(fn: (event: unknown) => Promise<unknown>) {
          return async (event: unknown) => fn(event);
        }
        export const handler = withAuth(async () => "re-exported wrap");
      `,
      "/index.ts": `export { handler } from "./impl";`,
      "/mod.ts": `
        import { handler as inner } from "./index";
        export const handler = inner;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain("re-exported wrap");
  });

  it("resolves a second export in a file it already extracted, walking into the imported file", () => {
    const project = projectOf({
      "/impl.ts": `export const realHandler = async () => "from impl";`,
      "/mod.ts": `
        import { realHandler } from "./impl";
        export const local = async () => "local";
        export const imported = realHandler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "local")),
    ).toContain("local");
    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "imported")),
    ).toContain("from impl");
  });

  it("gives no answer when a factory calls two of its parameters", () => {
    const project = projectOf({
      "/mod.ts": `
        function compose(
          outer: (event: unknown) => Promise<unknown>,
          inner: (event: unknown) => Promise<unknown>,
        ) {
          return async (event: unknown) => {
            await outer(event);
            return inner(event);
          };
        }
        export const handler = compose(
          async () => "outer body",
          async () => "inner body",
        );
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveCallable(exportValue(project, "/mod.ts", "handler")),
    ).toBeNull();
  });

  it("returns null for a value that is not a function", () => {
    const project = projectOf({
      "/mod.ts": "export const handler = 42;",
    });
    const store = new ResolutionStore();

    expect(
      store.resolveCallable(exportValue(project, "/mod.ts", "handler")),
    ).toBeNull();
  });

  it("returns null for an unresolvable wrapper", () => {
    const project = projectOf({
      "/mod.ts": `
        import { mystery } from "some-package";
        export const handler = mystery(async () => "unreachable");
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveCallable(exportValue(project, "/mod.ts", "handler")),
    ).toBeNull();
  });
});

describe("what Object.assign hands back", () => {
  /** The object literal `merged` in /use.ts comes down to, as written. */
  function mergedObject(source: string): string | null {
    const project = projectOf({ "/use.ts": source });
    const resolved = new ResolutionStore().resolveObject(
      exportValue(project, "/use.ts", "merged"),
    );
    return resolved === null ? null : resolved.getText().replace(/\s+/g, " ");
  }

  /** The function `ReportCard` in /use.ts comes down to, as written. */
  function reportCard(source: string): string | null {
    const project = projectOf({ "/use.ts": source });
    return resolvedBody(
      new ResolutionStore(),
      exportValue(project, "/use.ts", "ReportCard"),
    );
  }

  it("is the named target the sources were copied onto", () => {
    expect(
      mergedObject(`
        const ACCOUNTS_TABLE = { table: "dim_account" };
        export const merged = Object.assign(ACCOUNTS_TABLE, { schema: "core" });
      `),
    ).toBe('{ table: "dim_account" }');
  });

  it("is not an empty literal target, which the call copies onto a new object", () => {
    expect(
      mergedObject(`
        const ACCOUNTS_TABLE = { table: "dim_account" };
        export const merged = Object.assign({}, ACCOUNTS_TABLE, { schema: "core" });
      `),
    ).toBeNull();
  });

  it("is the component a name was assigned, with its parts added on", () => {
    expect(
      reportCard(`
        const Root = () => { draw(); };
        export const ReportCard = Object.assign(Root, { Title: () => null });
      `),
    ).toBe("() => { draw(); }");
  });

  it("is a function written straight in as the target", () => {
    expect(
      reportCard(`
        export const ReportCard = Object.assign(() => { draw(); }, { title: "Accounts" });
      `),
    ).toBe("() => { draw(); }");
  });

  it("is not taken from a project's own Object", () => {
    expect(
      reportCard(`
        const Object = { assign: (a: unknown, b: unknown) => b };
        const Root = () => { draw(); };
        export const ReportCard = Object.assign(Root, () => { other(); });
      `),
    ).toBe("() => { other(); }");
  });
});

describe("a name a destructuring pattern binds", () => {
  it("reads the name off the container the pattern took it apart from", () => {
    const project = projectOf({
      "/mod.ts": `
        const impl = async () => "destructured";
        const holder = { handler: impl };
        const { handler } = holder;
        export const route = handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "route")),
    ).toContain('"destructured"');
  });

  it("follows a name the pattern renamed on the way out", () => {
    const project = projectOf({
      "/mod.ts": `
        const impl = async () => "renamed";
        const { handler: local } = { handler: impl };
        export const route = local;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "route")),
    ).toContain('"renamed"');
  });

  it("takes the default where the container holds nothing under the name", () => {
    const project = projectOf({
      "/mod.ts": `
        const fallback = async () => "the default";
        const holder: { handler?: () => Promise<string> } = {};
        const { handler = fallback } = holder;
        export const route = handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "route")),
    ).toContain("the default");
  });

  it("answers with neither where a default sits beside a value the container holds", () => {
    const project = projectOf({
      "/mod.ts": `
        const fallback = async () => "the default";
        const supplied = async () => "the supplied one";
        const holder = { handler: supplied };
        const { handler = fallback } = holder;
        export const route = handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveCallable(exportValue(project, "/mod.ts", "route")),
    ).toBeNull();
  });

  it("reads a nested pattern off what the pattern around it takes", () => {
    const project = projectOf({
      "/mod.ts": `
        const holder = {
          handler: async () => "outer",
          inner: { handler: async () => "nested" },
        };
        const { inner: { handler } } = holder;
        export const route = handler;
      `,
    });

    expect(
      resolvedBody(
        new ResolutionStore(),
        exportValue(project, "/mod.ts", "route"),
      ),
    ).toContain('"nested"');
  });

  it.each([
    ["a nested pattern", "const { inner: { handler = fallback } } = holder;"],
    ["an array pattern", "const [handler = fallback] = holder.list;"],
    [
      "a pattern inside an array pattern",
      "const [{ handler } = { handler: fallback }] = [holder];",
    ],
    [
      "a pattern in a loop's head",
      "for (const { handler = fallback } of [holder]) { exported.push(handler); }",
    ],
  ])("takes no default in %s the value has one for", (_, taken) => {
    const project = projectOf({
      "/mod.ts": `
        const fallback = async () => "the default";
        const supplied = async () => "the supplied one";
        const exported: unknown[] = [];
        const holder = {
          handler: supplied,
          inner: { handler: supplied },
          list: [supplied],
        };
        ${taken}
      `,
    });
    const file = project.getSourceFileOrThrow("/mod.ts");
    const name = file
      .getDescendantsOfKind(SyntaxKind.BindingElement)
      .map((element) => element.getNameNode())
      .find((node) => node.getText() === "handler") as Node;

    expect(new ResolutionStore().resolveCallable(name)).toBeNull();
  });

  it("follows a name a pattern bound in another module", () => {
    const project = projectOf({
      "/impl.ts": `
        const built = { handler: async () => "across modules" };
        export const { handler } = built;
      `,
      "/mod.ts": `
        import { handler } from "./impl";
        export const route = handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "route")),
    ).toContain('"across modules"');
  });
});

describe("a function written more than once", () => {
  it("follows an overloaded function to the declaration carrying the body", () => {
    const project = projectOf({
      "/mod.ts": `
        async function impl(): Promise<string>;
        async function impl(arg: number): Promise<string>;
        async function impl(arg?: number): Promise<string> {
          return "overloaded";
        }
        export const handler = impl;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"overloaded"');
  });

  it("reads a function a declaration file declares, which has no body anywhere", () => {
    const project = projectOf({
      "/impl.d.ts": "export declare function handler(): Promise<string>;",
      "/mod.ts": `
        import { handler } from "./impl";
        export const route = handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveCallable(exportValue(project, "/mod.ts", "route")),
    ).not.toBeNull();
  });
});

describe("a shorthand property", () => {
  it("reads the shorthand back to the function the local name holds", () => {
    const project = projectOf({
      "/mod.ts": `
        const handler = async () => "shorthand";
        const routes = { handler };
        export const route = routes.handler;
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "route")),
    ).toContain('"shorthand"');
  });
});

describe("a query rooted at a wrapped value", () => {
  function argumentOf(
    project: Project,
    file: string,
    callee: string,
    position: number,
  ): Node {
    const call = project
      .getSourceFileOrThrow(file)
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((candidate) => candidate.getExpression().getText() === callee);
    if (call === undefined) {
      throw new Error(`No call to ${callee} in ${file}`);
    }
    return call.getArguments()[position] as Node;
  }

  it("resolves a handler argument written with a cast", () => {
    const project = projectOf({
      "/mod.ts": `
        type H = () => Promise<string>;
        const local = async () => "cast handler";
        app.get("/x", local as H);
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, argumentOf(project, "/mod.ts", "app.get", 1)),
    ).toContain("cast handler");
  });

  it("resolves a handler argument written with a non-null or angle-bracket assertion", () => {
    const project = projectOf({
      "/mod.ts": `
        type H = () => Promise<string>;
        const local: H | undefined = async () => "asserted handler";
        const other = async () => "bracketed handler";
        app.get("/x", local!);
        app.post("/y", <H>other);
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, argumentOf(project, "/mod.ts", "app.get", 1)),
    ).toContain("asserted handler");
    expect(
      resolvedBody(store, argumentOf(project, "/mod.ts", "app.post", 1)),
    ).toContain("bracketed handler");
  });

  it("resolves a route object argument written with `as const`", () => {
    const project = projectOf({
      "/contract.ts": `export const route = { method: "get", path: "/x" };`,
      "/mod.ts": `
        import { route } from "./contract";
        app.openapi(route as const, async () => "h");
      `,
    });
    const store = new ResolutionStore();
    const resolved = store.resolveObject(
      argumentOf(project, "/mod.ts", "app.openapi", 0),
    );

    expect(resolved?.getText()).toContain('path: "/x"');
  });

  it("gives a repeated question the same answer and still counts the files it read", () => {
    const project = projectOf({
      "/contract.ts": `export const route = { method: "get", path: "/x" };`,
      "/mod.ts": `
        import { route } from "./contract";
        app.openapi(route, async () => "h");
      `,
    });
    const store = new ResolutionStore();
    const route = argumentOf(project, "/mod.ts", "app.openapi", 0);
    const first = store.resolveObject(route);
    const sink = createDependencySink();
    const second = withDependencySink(sink, () => store.resolveObject(route));

    expect(first?.getText()).toContain('path: "/x"');
    expect(second).toBe(first);
    expect([...sink.files]).toContain("/contract.ts");
  });

  it("finds the same places for a value after another question followed it into the function a call runs", () => {
    const project = projectOf({
      "/setup.ts": `
        const setup = (served: any) => { served.port = 80; };
        export const helpers = { setup };
      `,
      "/main.ts": `
        import { helpers } from "./setup";
        const { setup } = helpers;
        const server = { port: 0 };
        setup(server);
      `,
    });
    const literal = exportValue(project, "/main.ts", "server");
    const store = new ResolutionStore();
    store.extractFiles(project.getSourceFiles());
    const usesOf = (key: string) => store.heldUsesOf([key]).get(key);
    const alone = usesOf(nodeId(literal));
    const [arrivals] = store.arrivalsAt(alone?.arguments ?? []).values();
    const [parameter = ""] = arrivals?.given.keys() ?? [];

    expect(usesOf(parameter)?.places).toContain(parameter);
    expect(alone?.places).not.toContain(parameter);
    expect(usesOf(nodeId(literal))).toEqual(alone);
  });

  it("records every search for callers, whoever asks and however often", () => {
    const project = projectOf({
      "/orders.ts": "export function get(run: any) { return run(); }",
      "/late.ts": `import { get } from "./orders"; get(() => 1);`,
    });
    const store = new ResolutionStore();
    const orders = project.getSourceFileOrThrow("/orders.ts");
    const recordedBy = (search: () => void) => {
      const sink = createDependencySink();
      withDependencySink(sink, search);
      return [...sink.files];
    };

    // The one method every reader of callers goes through.
    const search = () => store["readPossibleCallersOf"](orders);

    expect(recordedBy(search)).toContain(callersOf("/orders.ts"));
    expect(recordedBy(search)).toContain(callersOf("/orders.ts"));
  });

  it("records what finding a class's constructions read, on a repeated question too", () => {
    const project = projectOf({
      "/kept.ts": "export class Kept {}",
      "/late.ts": `import { Kept } from "./kept"; new Kept();`,
    });
    const store = new ResolutionStore();
    const kept = project
      .getSourceFileOrThrow("/kept.ts")
      .getClassOrThrow("Kept");
    const first = createDependencySink();
    const second = createDependencySink();

    withDependencySink(first, () => store.constructionSitesOf(kept));
    withDependencySink(second, () => store.constructionSitesOf(kept));

    expect([...first.files]).toContain(callersOf("/kept.ts"));
    expect(second.files).toEqual(first.files);
  });

  it("keeps an answer it had to ask again while the files read since add nothing it looked up", () => {
    const elsewhere = (path: string) => `
      const elsewhere = { method: "get", path: "${path}" };
      app.openapi(elsewhere, async () => "o");
    `;
    const project = projectOf({
      "/contract.ts": `export const route = { method: "get", path: "/x" };`,
      "/mod.ts": `
        import { route } from "./contract";
        app.openapi(route, async () => "h");
      `,
      // Read first, so that no relation the question finds empty gets
      // its first fact from a file read afterwards.
      "/earlier.ts": elsewhere("/w"),
      "/between.ts": elsewhere("/v"),
      "/other.ts": elsewhere("/y"),
    });
    const store = new ResolutionStore();
    const objectIn = (file: string) =>
      store.resolveObject(argumentOf(project, file, "app.openapi", 0));
    objectIn("/earlier.ts");
    objectIn("/mod.ts");
    objectIn("/between.ts");
    const askedAgain = objectIn("/mod.ts");
    objectIn("/other.ts");
    const kept = profileEvaluation(() => objectIn("/mod.ts"));

    expect(askedAgain?.getText()).toContain('path: "/x"');
    expect(kept.result).toBe(askedAgain);
    expect(kept.profile.evaluations).toBe(0);
  });

  it("asks once which function a call returns", () => {
    const project = projectOf({
      "/mod.ts": `
        function requireCaller() { return function guard() {}; }
        app.use(requireCaller());
      `,
    });
    const store = new ResolutionStore();
    const call = argumentOf(project, "/mod.ts", "app.use", 0);
    const first = store.resolveReturnedCallable(call);
    const again = profileEvaluation(() => store.resolveReturnedCallable(call));

    expect(first?.getText()).toContain("guard");
    expect(again.result).toBe(first);
    expect(again.profile.evaluations).toBe(0);
  });
});

describe("filesImportingTransitively", () => {
  function reaches(
    store: ResolutionStore,
    file: SourceFile,
    packages: string[],
  ): boolean {
    return store
      .filesImportingTransitively([{ sourceFiles: [file], packages }])[0]
      .has(file);
  }

  it("sees a direct import", () => {
    const project = projectOf({
      "/mod.ts": `import { SendMessageCommand } from "@aws-sdk/client-sqs";`,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/mod.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(true);
  });

  it("sees a package through a project-local barrel", () => {
    const project = projectOf({
      "/aws/sqs.ts": `export { SendMessageCommand } from "@aws-sdk/client-sqs";`,
      "/service.ts": `
        import { SendMessageCommand } from "./aws/sqs";
        export const send = () => new SendMessageCommand({});
      `,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/service.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(true);
  });

  it("sees a package through export * chains", () => {
    const project = projectOf({
      "/aws/deep.ts": `export * from "@aws-sdk/client-sqs";`,
      "/aws/index.ts": `export * from "./deep";`,
      "/service.ts": `import { SendMessageCommand } from "./aws/index";`,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/service.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(true);
  });

  it("matches a subpath import of the target package", () => {
    const project = projectOf({
      "/mod.ts": `import { thing } from "@aws-sdk/client-sqs/internals";`,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/mod.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(true);
  });

  it("says no when nothing reaches the package", () => {
    const project = projectOf({
      "/other.ts": "export const x = 1;",
      "/mod.ts": `import { x } from "./other";`,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/mod.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(false);
  });

  it("answers every file in the set from one pass", () => {
    const project = projectOf({
      "/aws/sqs.ts": `export { SendMessageCommand } from "@aws-sdk/client-sqs";`,
      "/mid.ts": `export { SendMessageCommand } from "./aws/sqs";`,
      "/service.ts": `import { SendMessageCommand } from "./mid";`,
      "/unrelated.ts": "export const x = 1;",
    });
    const store = new ResolutionStore();
    const files = project.getSourceFiles();

    const [reaching] = store.filesImportingTransitively([
      { sourceFiles: files, packages: ["@aws-sdk/client-sqs"] },
    ]);

    expect([...reaching].map((f) => f.getFilePath()).sort()).toEqual([
      "/aws/sqs.ts",
      "/mid.ts",
      "/service.ts",
    ]);
  });

  it("answers the same file twice the same way", () => {
    const project = projectOf({
      "/aws/sqs.ts": `export { SendMessageCommand } from "@aws-sdk/client-sqs";`,
      "/service.ts": `import { SendMessageCommand } from "./aws/sqs";`,
    });
    const store = new ResolutionStore();
    const file = project.getSourceFileOrThrow("/service.ts");

    expect(reaches(store, file, ["@aws-sdk/client-sqs"])).toBe(true);
    expect(reaches(store, file, ["@aws-sdk/client-sqs"])).toBe(true);
  });

  it("carries an answer up to a file asked about later", () => {
    const project = projectOf({
      "/aws/sqs.ts": `export { SendMessageCommand } from "@aws-sdk/client-sqs";`,
      "/mid.ts": `export { SendMessageCommand } from "./aws/sqs";`,
      "/service.ts": `import { SendMessageCommand } from "./mid";`,
    });
    const store = new ResolutionStore();
    const gates = ["@aws-sdk/client-sqs"];

    expect(reaches(store, project.getSourceFileOrThrow("/mid.ts"), gates)).toBe(
      true,
    );
    expect(
      reaches(store, project.getSourceFileOrThrow("/service.ts"), gates),
    ).toBe(true);
  });

  it("keeps a no for every file the earlier ask covered", () => {
    const project = projectOf({
      "/leaf.ts": "export const x = 1;",
      "/mid.ts": `export { x } from "./leaf";`,
      "/service.ts": `import { x } from "./mid";`,
    });
    const store = new ResolutionStore();
    const gates = ["@aws-sdk/client-sqs"];

    expect(
      reaches(store, project.getSourceFileOrThrow("/service.ts"), gates),
    ).toBe(false);
    expect(reaches(store, project.getSourceFileOrThrow("/mid.ts"), gates)).toBe(
      false,
    );
  });

  it("answers a package nobody asked about until now", () => {
    const project = projectOf({
      "/mid.ts": `export { Client } from "@aws-sdk/client-s3";`,
      "/service.ts": `import { Client } from "./mid";`,
    });
    const store = new ResolutionStore();
    const service = project.getSourceFileOrThrow("/service.ts");

    expect(reaches(store, service, ["@aws-sdk/client-sqs"])).toBe(false);
    expect(reaches(store, service, ["@aws-sdk/client-s3"])).toBe(true);
  });

  it("walks a cycle without looping", () => {
    const project = projectOf({
      "/a.ts": `import { b } from "./b"; export const a = b;`,
      "/b.ts": `import { a } from "./a"; export const b = a;`,
    });
    const store = new ResolutionStore();

    expect(
      reaches(store, project.getSourceFileOrThrow("/a.ts"), [
        "@aws-sdk/client-sqs",
      ]),
    ).toBe(false);
  });
});

describe("resolveWrittenValue", () => {
  function usageOf(project: Project, file: string, name: string): Node {
    const sourceFile = project.getSourceFileOrThrow(file);
    const found = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .flatMap((call) => call.getArguments())
      .find((arg) => arg.getText() === name);
    if (found === undefined) {
      throw new Error(`No use of ${name} in ${file}`);
    }
    return found;
  }

  it("follows a name to the tag call it is written as", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function gql(source: string): unknown;
        declare function run(doc: unknown): void;
        const DOC = gql(\`query WidgetSettings { widgetSettings { id } }\`);
        export function go() { run(DOC); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "DOC"),
    );
    expect(written?.getText()).toContain("query WidgetSettings");
  });

  it("follows a name across a module boundary and a barrel", () => {
    const project = projectOf({
      "/documents.ts": `
        declare function gql(source: string): unknown;
        export const DOC = gql(\`query WidgetSettings { widgetSettings { id } }\`);
      `,
      "/barrel.ts": `export { DOC } from "./documents.js";`,
      "/mod.ts": `
        import { DOC } from "./barrel.js";
        declare function run(doc: unknown): void;
        export function go() { run(DOC); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "DOC"),
    );
    expect(written?.getText()).toContain("query WidgetSettings");
  });

  it("gives no value for a call whose function has a return that settles on nothing", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function run(size: unknown): void;
        declare const missing: boolean;
        declare const disk: { size: number };
        function dirSize(path: string) {
          if (missing) {
            return 0;
          }
          return disk.size;
        }
        export function go() { run(dirSize("/tmp")); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", 'dirSize("/tmp")'),
    );
    expect(written?.getText()).not.toBe("0");
  });

  const OTHER_FILE = `
    declare function run(value: unknown): void;
    const NAME = "other";
    export function go() { run(NAME); }
  `;

  it("keeps a miss that never read a caller after the store reads more files", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const DOC: unknown;
        declare function run(doc: unknown): void;
        export function go() { run(DOC); }
      `,
      "/other.ts": OTHER_FILE,
    });
    const store = new ResolutionStore();
    const doc = usageOf(project, "/mod.ts", "DOC");
    const first = store.resolveWrittenValue(doc);
    store.resolveWrittenValue(usageOf(project, "/other.ts", "NAME"));
    const again = profileEvaluation(() => store.resolveWrittenValue(doc));

    expect(first).toBeNull();
    expect(again.result).toBeNull();
    expect(again.profile.evaluations).toBe(0);
  });

  it("asks again about a parameter it found nothing for after the store reads a caller", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function run(doc: unknown): void;
        export function go(param: unknown) { run(param); }
      `,
      "/main.ts": `
        import { go } from "./mod";
        declare function run(doc: unknown): void;
        const NAME = "from main";
        run(NAME);
        go(NAME);
      `,
    });
    const store = new ResolutionStore();
    store.notePossibleCallers([project.getSourceFileOrThrow("/mod.ts")]);
    const param = usageOf(project, "/mod.ts", "param");
    const first = store.resolveWrittenValue(param);
    store.resolveWrittenValue(usageOf(project, "/main.ts", "NAME"));

    expect(first).toBeNull();
    expect(store.resolveWrittenValue(param)?.getText()).toBe('"from main"');
  });

  // The type checker settles both member reads by itself. A member read
  // off `import(...)` also steps through the module's export, and the
  // two routes have to land on the one value.
  it.each([
    {
      form: "a namespace import",
      mod: `
        import * as settings from "./settings.js";
        declare function run(value: unknown): void;
        export function go() { run(settings.ALGORITHM); }
      `,
      read: "settings.ALGORITHM",
    },
    {
      form: "an import call",
      mod: `
        declare function run(value: unknown): void;
        export async function go() { run((await import("./settings.js")).ALGORITHM); }
      `,
      read: `(await import("./settings.js")).ALGORITHM`,
    },
  ])(
    "reads a member of $form as the one value the module exports",
    ({ mod, read }) => {
      const project = projectOf({
        "/settings.ts": `export const ALGORITHM = "HS256";`,
        "/mod.ts": mod,
      });
      const store = new ResolutionStore();

      const written = store.resolveWrittenValue(
        usageOf(project, "/mod.ts", read),
      );
      expect(written?.getText()).toBe(`"HS256"`);
    },
  );

  it("answers with the object literal a name holds", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function run(doc: unknown): void;
        const DOC = { kind: "Document" };
        export function go() { run(DOC); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "DOC"),
    );
    expect(written?.getText()).toContain("Document");
  });

  it("answers with the computing expression when a value is decided at runtime", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function gql(source: string): unknown;
        declare function run(doc: unknown): void;
        declare const legacy: boolean;
        const A = gql(\`query A { a }\`);
        const B = gql(\`query B { b }\`);
        const DOC = legacy ? A : B;
        export function go() { run(DOC); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "DOC"),
    );
    expect(written?.getKindName()).toBe("ConditionalExpression");
  });

  const PRESIGNER = {
    "/sdk.ts":
      "export class GetObjectCommand { constructor(input: unknown) {} }",
    "/mod.ts": `
      import { GetObjectCommand } from "./sdk.js";
      declare function getSignedUrl(client: unknown, command: unknown): string;
      declare const client: unknown;
      export function urlFor(key: string) {
        const command = new GetObjectCommand({ Bucket: "uploads", Key: key });
        return getSignedUrl(client, command);
      }
    `,
  };

  it("gives the construction a name was written as, not the class it makes one of", () => {
    const project = projectOf(PRESIGNER);
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "command"),
    );
    expect(written?.getKindName()).toBe("NewExpression");
  });

  it("gives that same answer after an unrelated query widened the walk", () => {
    const project = projectOf(PRESIGNER);
    const store = new ResolutionStore();

    // Nothing settles the client, so this walks out over the imports of
    // the file and extracts the class the command is made from.
    expect(
      store.resolveWrittenValue(usageOf(project, "/mod.ts", "client")),
    ).toBeNull();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "command"),
    );
    expect(written?.getKindName()).toBe("NewExpression");
  });

  const THROUGH_FILES = {
    "/build.ts": `export const build = () => ({ base: "/api" });`,
    "/first.ts": `import { build } from "./build.js"; export const first = () => build();`,
    "/mod.ts": `
      import { first } from "./first.js";
      declare function run(...values: unknown[]): void;
      const made = () => first();
      const kept = made();
      export function go() { run(made()); run(kept); }
    `,
  };

  it("follows a call through every function that returns another's call", () => {
    const project = projectOf(THROUGH_FILES);
    const call = usageOf(project, "/mod.ts", "made()");
    const store = new ResolutionStore();

    expect(store.resolveWrittenValue(call)?.getText()).toBe('{ base: "/api" }');
    expect(store.resolveWrittenStep(call)?.getText()).toBe("first()");
    expect(store.resolveEvaluatedValue(call)?.getText()).toBe("first()");
  });

  it("gives the same answers whichever of them is asked first", () => {
    const project = projectOf(THROUGH_FILES);
    const call = usageOf(project, "/mod.ts", "made()");
    const store = new ResolutionStore();

    expect(store.resolveWrittenStep(call)?.getText()).toBe("first()");
    expect(store.resolveWrittenValue(call)?.getText()).toBe('{ base: "/api" }');
    expect(store.resolveWrittenStep(call)?.getText()).toBe("first()");
  });

  it("stops at the call for a name set to one", () => {
    const project = projectOf(THROUGH_FILES);
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usageOf(project, "/mod.ts", "kept"),
    );
    expect(written?.getText()).toBe("made()");
  });
});

describe("several values in one question", () => {
  const FILES = {
    "/documents.ts": `
      declare function gql(source: string): unknown;
      export const ORDERS = gql(\`query Orders { orders { id } }\`);
    `,
    "/handlers.ts": `
      export const list = () => "list";
      export const show = () => "show";
    `,
    "/mod.ts": `
      import { ORDERS } from "./documents.js";
      import { list, show } from "./handlers.js";
      declare function run(...values: unknown[]): void;
      declare const legacy: boolean;
      const TABLE = "dim_account";
      const settings = { table: TABLE };
      const either = legacy ? list : show;
      const alias = list;
      export function go(input: string) {
        run(ORDERS, TABLE, settings, input, either, alias, list, ORDERS);
      }
    `,
  };

  /** Every argument `run` is handed in `/mod.ts`, in order. */
  function argumentsOfRun(project: Project): Node[] {
    const call = project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getExpression().getText() === "run");
    if (call === undefined) {
      throw new Error("no call of run in the fixture");
    }
    return call.getArguments();
  }

  const textOf = (node: Node | null | undefined) => node?.getText() ?? null;

  it("gives each value the written value it gets when asked alone", () => {
    const project = projectOf(FILES);
    const values = argumentsOfRun(project);
    const together = new ResolutionStore().resolveWrittenValues(values);
    const alone = new ResolutionStore();

    expect(values.map((value) => textOf(together.get(value)))).toEqual(
      values.map((value) => textOf(alone.resolveWrittenValue(value))),
    );
  });

  it("gives each value the function it gets when asked alone", () => {
    const project = projectOf(FILES);
    const values = argumentsOfRun(project);
    const together = new ResolutionStore().resolveCallables(values);
    const alone = new ResolutionStore();

    expect(values.map((value) => textOf(together.get(value)))).toEqual(
      values.map((value) => textOf(alone.resolveCallable(value))),
    );
    expect(textOf(together.get(values[5] as Node))).toBe('() => "list"');
    expect(together.get(values[4] as Node)).toBeNull();
  });

  it("costs as many evaluations for every argument as for the ones that reach other files or callers", () => {
    const project = projectOf(FILES);
    const values = argumentsOfRun(project);
    const together = profileEvaluation(() =>
      new ResolutionStore().resolveWrittenValues(values),
    ).profile.evaluations;
    const crossingOne = profileEvaluation(() =>
      new ResolutionStore().resolveWrittenValues([
        values[0] as Node,
        values[3] as Node,
        values[4] as Node,
      ]),
    ).profile.evaluations;

    expect(together).toBe(crossingOne);
  });
});

describe("an answer, whatever was asked before it", () => {
  const TWO_BRANCHES = {
    "/impl.ts": `export const remote = async () => "remote";`,
    "/mod.ts": `
      import { remote } from "./impl.js";
      const local: (() => Promise<string>) | undefined = async () => "local";
      export const handler = local || remote;
    `,
  };

  it("gives every source of a fallback whose other branch is imported", () => {
    const project = projectOf(TWO_BRANCHES);
    const store = new ResolutionStore();

    const value = exportValue(project, "/mod.ts", "handler");
    expect(store.resolveCallableSources(value)).toHaveLength(2);
    expect(store.resolveCallable(value)).toBeNull();
  });

  it("gives the same sources after an earlier query extracted the imported file", () => {
    const project = projectOf(TWO_BRANCHES);
    const cold = new ResolutionStore();
    const warm = new ResolutionStore();
    warm.resolveCallable(exportValue(project, "/impl.ts", "remote"));

    const value = exportValue(project, "/mod.ts", "handler");
    expect(warm.resolveCallableSources(value)).toHaveLength(2);
    expect(cold.resolveCallableSources(value)).toHaveLength(2);
  });
});

describe("a value written as a fallback", () => {
  function usedAs(project: Project, file: string, name: string): Node {
    const sourceFile = project.getSourceFileOrThrow(file);
    const found = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .flatMap((call) => call.getArguments())
      .find((arg) => arg.getText() === name);
    if (found === undefined) {
      throw new Error(`No use of ${name} in ${file}`);
    }
    return found;
  }

  it("resolves the branch that resolves when the other is a global cache", () => {
    const project = projectOf({
      "/mod.ts": `
        export const handler = (globalThis as any).cached || (async () => "built");
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, exportValue(project, "/mod.ts", "handler")),
    ).toContain('"built"');
  });

  it("answers with the construction a client singleton falls back to", () => {
    const project = projectOf({
      "/client.ts": `
        import { Client } from "client-lib";
        export const client = (globalThis as any).cachedClient || new Client();
      `,
      "/mod.ts": `
        import { client } from "./client.js";
        declare function run(c: unknown): void;
        export function go() { run(client); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usedAs(project, "/mod.ts", "client"),
    );
    expect(written?.getText()).toBe("new Client()");
  });

  it("answers with the default a config read falls back to", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function run(name: string): void;
        const TABLE = process.env.TABLE ?? "orders-prod";
        export function go() { run(TABLE); }
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      usedAs(project, "/mod.ts", "TABLE"),
    );
    expect(written?.getText()).toBe('"orders-prod"');
  });

  it("gives every source and no single answer when both branches resolve", () => {
    const project = projectOf({
      "/mod.ts": `
        const primary: (() => string) | undefined = () => "primary";
        const secondary = () => "secondary";
        export const handler = primary || secondary;
      `,
    });
    const store = new ResolutionStore();

    const value = exportValue(project, "/mod.ts", "handler");
    expect(store.resolveCallableSources(value)).toHaveLength(2);
    expect(store.resolveCallable(value)).toBeNull();
  });
});

describe("a binding written more than once", () => {
  function bindingOf(project: Project, file: string, name: string): Node {
    return project
      .getSourceFileOrThrow(file)
      .getVariableDeclarationOrThrow(name);
  }

  it("resolves to the last write when the module writes it straight through", () => {
    const project = projectOf({
      "/mod.ts": `
        function later() { return "later"; }
        let handler = () => "first";
        handler = later;
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, bindingOf(project, "/mod.ts", "handler")),
    ).toContain('"later"');
  });

  it("resolves to nothing when a branch decides which write runs", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const useLater: boolean;
        function later() { return "later"; }
        let handler = () => "first";
        if (useLater) { handler = later; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(resolvedBody(store, bindingOf(project, "/mod.ts", "handler"))).toBe(
      null,
    );
  });

  it("resolves to nothing when a function body does the writing", () => {
    const project = projectOf({
      "/mod.ts": `
        function later() { return "later"; }
        let handler = () => "first";
        export function install() { handler = later; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(resolvedBody(store, bindingOf(project, "/mod.ts", "handler"))).toBe(
      null,
    );
  });

  /** What `handler` is where `register` is given it, in a function that gets `first` and writes it. */
  function registered(declaration: string, write: string): string | null {
    const project = projectOf({
      "/mod.ts": `
        declare const row: any;
        declare function register(fn: unknown): void;
        declare function later(): string;
        function install(${declaration}) {
          ${write}
          register(handler);
        }
        install(() => "first");
      `,
    });
    const [handler] = project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getText() === "register")
      .flatMap((call) => call.getArguments());
    if (handler === undefined) {
      throw new Error("register is given nothing");
    }
    return resolvedBody(new ResolutionStore(), handler);
  }

  it.each([
    ["is set to something else", "handler = later;"],
    ["is set through a cast", "(handler as any) = later;"],
    ["is set after a branch", "if (row) { handler = row; } handler = later;"],
  ])("resolves a parameter to what it was set to when it %s", (_, write) => {
    expect(registered("handler: any", write)).toContain("function later()");
  });

  it.each([
    ["is set in a branch", "if (row) { handler = later; }"],
    ["is set in a list pattern", "[handler] = row;"],
    ["is set in an object pattern", "({ handler } = row);"],
    ["is set by a loop's head", "for (handler of row) {}"],
    ["is set in a callback", "row.then(() => { handler = later; });"],
  ])("resolves a parameter to nothing when it %s", (_, write) => {
    expect(registered("handler: any", write)).toBeNull();
  });

  it.each([
    ["nothing writes it", ""],
    ["a write fills in what a caller left out", "handler = handler || later;"],
    ["a field of it is written", "handler.label = row;"],
  ])("resolves a parameter to what the caller passes when %s", (_, write) => {
    expect(registered("handler: any", write)).toContain('"first"');
  });

  it.each([
    ["const { handler } = { handler: () => 1 };", "() => 1"],
    ["let { handler } = { handler: () => 1 };", "() => 1"],
    [
      "let { handler } = { handler: () => 1 }; handler = later;",
      "declare function later(): string;",
    ],
    ["let { run: handler } = { run: () => 1 }; [handler] = row;", null],
  ])("resolves what a pattern binds after %s", (written, expected) => {
    expect(registered("first: any", written)).toBe(expected);
  });

  it("resolves to the one write that comes to a function when a loop writes an element nothing states", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const steps: Array<() => string>;
        let handler = () => "first";
        for (const step of steps) { handler = step; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(resolvedBody(store, bindingOf(project, "/mod.ts", "handler"))).toBe(
      '() => "first"',
    );
  });

  it("resolves to nothing when a loop writes a second function", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const steps: string[];
        function later() { return "later"; }
        let handler = () => "first";
        for (const step of steps) { handler = later; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(resolvedBody(store, bindingOf(project, "/mod.ts", "handler"))).toBe(
      null,
    );
  });

  it.each([
    ["the module reads it before", "register(handler); handler = later;"],
    [
      "a branch wrote it before",
      "if (slow) { handler = () => 'slow'; } handler = later;",
    ],
    [
      "both arms write it",
      "if (slow) { handler = later; } else { handler = later; }",
    ],
  ])("resolves to the last write when %s", (_, writes) => {
    const project = projectOf({
      "/mod.ts": `
        declare const slow: boolean;
        declare function register(fn: unknown): void;
        function later() { return "later"; }
        let handler = () => "first";
        ${writes}
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, bindingOf(project, "/mod.ts", "handler")),
    ).toContain('"later"');
  });

  it("reads a document off the write that survives", () => {
    const project = projectOf({
      "/mod.ts": `
        declare function gql(source: string): unknown;
        let DOC = gql(\`query First { first }\`);
        DOC = gql(\`query Second { second }\`);
        export { DOC };
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      bindingOf(project, "/mod.ts", "DOC"),
    );
    expect(written?.getText()).toContain("query Second");
  });

  it("resolves to the construction when a guard writes it once behind a check", () => {
    const project = projectOf({
      "/mod.ts": `
        declare class Client {}
        let cachedClient: Client | null = null;
        function client() {
          if (!cachedClient) {
            cachedClient = new Client();
          }
          return cachedClient;
        }
        export { cachedClient };
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      bindingOf(project, "/mod.ts", "cachedClient"),
    );
    expect(written?.getText()).toBe("new Client()");
  });

  it("resolves an uninitialized name to the object literal a guard writes", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const parsed: Record<string, string | undefined>;
        let db: { instance: string | undefined };
        if (parsed.DB_INSTANCE) {
          db = { instance: parsed.DB_INSTANCE };
        }
        export { db };
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      bindingOf(project, "/mod.ts", "db"),
    );
    expect(written?.getText()).toBe("{ instance: parsed.DB_INSTANCE }");
  });

  it("resolves to the construction when a guard writes it once with ??=", () => {
    const project = projectOf({
      "/mod.ts": `
        declare class Client {}
        let cachedClient: Client | null = null;
        function client() {
          cachedClient ??= new Client();
          return cachedClient;
        }
        export { cachedClient };
      `,
    });
    const store = new ResolutionStore();

    const written = store.resolveWrittenValue(
      bindingOf(project, "/mod.ts", "cachedClient"),
    );
    expect(written?.getText()).toBe("new Client()");
  });

  it("resolves to nothing when the guarded writes are different constructions", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const useAlternate: boolean;
        declare class Client {}
        declare class OtherClient {}
        let cachedClient: unknown = null;
        if (useAlternate) {
          cachedClient = new OtherClient();
        } else {
          cachedClient = new Client();
        }
        export { cachedClient };
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveWrittenValue(bindingOf(project, "/mod.ts", "cachedClient")),
    ).toBe(null);
  });

  it("resolves to nothing when every write past the declaration is a null placeholder", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const flag: boolean;
        let cachedClient: unknown = null;
        if (flag) {
          cachedClient = null;
        }
        export { cachedClient };
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveWrittenValue(bindingOf(project, "/mod.ts", "cachedClient")),
    ).toBe(null);
  });

  /** What `url` is written as after `start` and a guard that writes it again. */
  function guardedUrl(start: string, again = '"/orders"'): string | null {
    const project = projectOf({
      "/mod.ts": `
        declare const flag: boolean;
        declare const request: { path: string };
        ${start}
        if (flag) {
          url = ${again};
        }
        export { url };
      `,
    });
    const written = new ResolutionStore().resolveWrittenValue(
      bindingOf(project, "/mod.ts", "url"),
    );
    return written?.getText() ?? null;
  }

  it("resolves to nothing where a guard writes something it can't read", () => {
    expect(guardedUrl('let url = "/orders";', "request.path")).toBe(null);
  });

  it("resolves to the text a guard writes over undefined or over nothing", () => {
    expect(guardedUrl("let url: string | undefined = undefined;")).toBe(
      '"/orders"',
    );
    expect(guardedUrl("let url: string | undefined;")).toBe('"/orders"');
  });

  it("counts null as a value of its own beside a text", () => {
    expect(guardedUrl("let url: string | null = null;")).toBe(null);
  });

  it("resolves to the text a method gives a field that starts with undefined or with nothing", () => {
    const written = (field: string): string | undefined => {
      const project = projectOf({
        "/mod.ts": `
          export class Orders {
            ${field}
            open() {
              this.url = "/orders";
            }
            list() {
              return this.url;
            }
          }
        `,
      });
      const read = project
        .getSourceFileOrThrow("/mod.ts")
        .getDescendantsOfKind(SyntaxKind.ReturnStatement)[0]
        ?.getExpressionOrThrow();
      return new ResolutionStore().resolveWrittenValue(read as Node)?.getText();
    };

    expect(written("url: string | undefined = undefined;")).toBe('"/orders"');
    expect(written("url?: string;")).toBe('"/orders"');
  });

  /** What the function's `return` gives back, as text. */
  function returned(source: string): string | null {
    const read = projectOf({ "/mod.ts": source })
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)[0]
      ?.getExpressionOrThrow();
    const written = new ResolutionStore().resolveWrittenValue(read as Node);
    return written?.getText() ?? null;
  }

  it("has no single value for a field that a method gives something unread", () => {
    expect(
      returned(`
        export class Orders {
          url = "/orders";
          configure(settings: { url: string }) {
            this.url = settings.url;
          }
          list() {
            return this.url;
          }
        }
      `),
    ).toBe(null);
  });

  it("has no single value for a property of an object that another write replaces", () => {
    const withWrite = (write: string): string => `
      declare const flag: boolean;
      declare function given(): { url: string };
      export function list() {
        ${write}
        return options.url;
      }
    `;

    expect(
      returned(
        withWrite(`
          let options = { url: "/orders" };
          if (flag) options = given();
        `),
      ),
    ).toBe(null);
    expect(
      returned(
        withWrite(`
          let options: { url: string } | null = null;
          if (flag) options = { url: "/orders" };
        `),
      ),
    ).toBe('"/orders"');
  });
});

describe("reads of a local written more than once", () => {
  const installed = (name: string, exported: string) => ({
    [`/node_modules/${name}/index.d.ts`]: `export declare function ${exported}(): { send(): void };`,
    [`/node_modules/${name}/package.json`]: JSON.stringify({
      name,
      types: "index.d.ts",
    }),
  });
  const MODULES = ["@acme/billing", "@acme/mail"];

  function readsOfClient(): Node[] {
    const project = projectOf({
      ...installed("@acme/billing", "openBilling"),
      ...installed("@acme/mail", "openMail"),
      "/mod.ts": `
        import { openBilling } from "@acme/billing";
        import { openMail } from "@acme/mail";
        declare function run(value: unknown): void;
        export function go(isTest: boolean) {
          let client = openBilling();
          run(client);
          client = openMail();
          run(client);
          if (isTest) {
            client = openBilling();
          }
          run(client);
        }
      `,
    });
    return project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getText() === "run")
      .flatMap((call) => call.getArguments());
  }

  /** What each question gives for each read, asked in this order. */
  function answers(reads: readonly Node[], order: readonly Node[]) {
    const store = new ResolutionStore();
    const byRead = new Map(
      order.map((read) => [
        read,
        {
          written: store.resolveWrittenValue(read)?.getText() ?? null,
          origins: store.importOriginsOf(read, MODULES).map((o) => o.module),
          billing: store
            .subjectConstructionOf(read, "@acme/billing", "openBilling")
            ?.getText(),
          mail: store
            .subjectConstructionOf(read, "@acme/mail", "openMail")
            ?.getText(),
        },
      ]),
    );
    return reads.map((read) => byRead.get(read));
  }

  const EACH = [
    {
      written: "openBilling()",
      origins: ["@acme/billing"],
      billing: "openBilling()",
      mail: undefined,
    },
    {
      written: "openMail()",
      origins: ["@acme/mail"],
      billing: undefined,
      mail: "openMail()",
    },
    {
      written: null,
      origins: expect.arrayContaining(MODULES),
      billing: undefined,
      mail: undefined,
    },
  ];

  it("get what the name has there, whichever is asked about first", () => {
    const reads = readsOfClient();

    expect(answers(reads, reads)).toEqual(EACH);
    expect(answers(reads, [...reads].reverse())).toEqual(EACH);
  });

  it("get it in one question too", () => {
    const reads = readsOfClient();
    const together = new ResolutionStore().resolveWrittenValues(reads);

    expect(reads.map((read) => together.get(read)?.getText() ?? null)).toEqual(
      EACH.map((one) => one.written),
    );
  });
});

describe("a call reached through a cached-client wrapper", () => {
  it("resolves to the construction the wrapper's guard settles on", () => {
    const project = projectOf({
      "/docClient.ts": `
        declare class DynamoDBDocumentClient {
          static from(base: unknown): DynamoDBDocumentClient;
          send(command: unknown): unknown;
        }
        declare function baseClient(): unknown;

        let cachedDocClient: DynamoDBDocumentClient | null = null;

        export function docClient() {
          if (!cachedDocClient) {
            cachedDocClient = DynamoDBDocumentClient.from(baseClient());
          }
          return cachedDocClient;
        }
      `,
      "/handlers.ts": `
        import { docClient } from "./docClient";
        declare class GetCommand {
          constructor(input: unknown);
        }
        function handler() {
          return docClient().send(new GetCommand({}));
        }
      `,
    });
    const store = new ResolutionStore();

    // What a storage pack asks of a call like this: which function the
    // receiver's callee calls, then what that function's return value
    // was written as.
    const receiverCallee = project
      .getSourceFileOrThrow("/handlers.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((call) => call.getExpression().getText() === "docClient")
      ?.getExpression();
    const wrapper = store.resolveCallable(receiverCallee as Node);
    const returned = wrapper
      ?.getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .find((statement) => statement.getExpression() !== undefined)
      ?.getExpression();

    expect(
      returned && store.resolveWrittenValue(returned as Node)?.getText(),
    ).toBe("DynamoDBDocumentClient.from(baseClient())");
  });
});

describe("resolveWrittenValue on a call whose receiver is itself a call", () => {
  function callNamed(project: Project, file: string, calleeText: string): Node {
    const call = project
      .getSourceFileOrThrow(file)
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getText() === calleeText);
    if (call === undefined) {
      throw new Error(`No call to ${calleeText} in ${file}`);
    }
    return call;
  }

  it("resolves to the construction a guarded wrapper's guard settles on", () => {
    const project = projectOf({
      "/docClient.ts": `
        declare class DynamoDBDocumentClient {
          static from(base: unknown): DynamoDBDocumentClient;
        }
        declare function baseClient(): unknown;

        let cachedDocClient: DynamoDBDocumentClient | null = null;

        export function docClient() {
          if (!cachedDocClient) {
            cachedDocClient = DynamoDBDocumentClient.from(baseClient());
          }
          return cachedDocClient;
        }
      `,
      "/handlers.ts": `
        import { docClient } from "./docClient";
        function handler() {
          return docClient();
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      store
        .resolveWrittenValue(callNamed(project, "/handlers.ts", "docClient"))
        ?.getText(),
    ).toBe("DynamoDBDocumentClient.from(baseClient())");
  });

  it("resolves to the construction a wrapper returns fresh", () => {
    const project = projectOf({
      "/client.ts": `
        declare class Client {
          static create(): Client;
        }
        export function client() {
          return Client.create();
        }
      `,
      "/handlers.ts": `
        import { client } from "./client";
        function handler() {
          return client();
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      store
        .resolveWrittenValue(callNamed(project, "/handlers.ts", "client"))
        ?.getText(),
    ).toBe("Client.create()");
  });

  it("resolves to the construction a wrapper returns from a module const", () => {
    const project = projectOf({
      "/client.ts": `
        declare class Client {
          static create(): Client;
        }
        const shared = Client.create();
        export function client() {
          return shared;
        }
      `,
      "/handlers.ts": `
        import { client } from "./client";
        function handler() {
          return client();
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      store
        .resolveWrittenValue(callNamed(project, "/handlers.ts", "client"))
        ?.getText(),
    ).toBe("Client.create()");
  });

  it("resolves to nothing when a wrapper returns one of its own parameters", () => {
    const project = projectOf({
      "/pick.ts": `
        export function pick(a?: unknown) {
          return a;
        }
      `,
      "/handlers.ts": `
        import { pick } from "./pick";
        function handler() {
          return pick();
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      store.resolveWrittenValue(callNamed(project, "/handlers.ts", "pick")),
    ).toBe(null);
  });
});

describe("subjectConstructionOf through a project wrapper", () => {
  function subjectReceiverOf(
    project: Project,
    file: string,
    methodName: string,
  ): Node {
    const call = project
      .getSourceFileOrThrow(file)
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => {
        const callee = c.getExpression();
        return (
          Node.isPropertyAccessExpression(callee) &&
          callee.getName() === methodName
        );
      });
    const callee = call?.getExpression();
    if (callee === undefined || !Node.isPropertyAccessExpression(callee)) {
      throw new Error(`No .${methodName}() call in ${file}`);
    }
    return callee.getExpression();
  }

  it("resolves a name bound to a wrapper call to the construction it returns", () => {
    const project = projectOf({
      "/routers.ts": `
        import { Router } from "express";
        export function buildItems() {
          return Router();
        }
      `,
      "/items.ts": `
        import { buildItems } from "./routers";
        export const router = buildItems();
        router.get("/:id", () => {});
      `,
    });
    const store = new ResolutionStore();
    const subject = subjectReceiverOf(project, "/items.ts", "get");

    expect(
      store.subjectConstructionOf(subject, "express", "Router")?.getText(),
    ).toBe("Router()");
  });

  it("resolves a name built by a member of a namespace import", () => {
    const project = projectOf({
      "/items.ts": `
        import * as express from "express";
        export const router = express.Router();
        router.get("/:id", () => {});
      `,
    });
    const store = new ResolutionStore();
    const subject = subjectReceiverOf(project, "/items.ts", "get");

    expect(
      store.subjectConstructionOf(subject, "express", "Router")?.getText(),
    ).toBe("express.Router()");
  });

  it("declines a name bound to a wrapper whose branches build two different routers", () => {
    const project = projectOf({
      "/routers.ts": `
        import { Router, default as express } from "express";
        export function buildItems(flag: boolean) {
          return flag ? Router() : express();
        }
      `,
      "/items.ts": `
        import { buildItems } from "./routers";
        export const router = buildItems(true);
        router.get("/:id", () => {});
      `,
    });
    const store = new ResolutionStore();
    const subject = subjectReceiverOf(project, "/items.ts", "get");

    expect(store.subjectConstructionOf(subject, "express", "Router")).toBe(
      null,
    );
  });

  it("declines a name bound to a call whose callee is not a project function", () => {
    const project = projectOf({
      "/items.ts": `
        import { createHash } from "crypto";
        export const router = createHash("sha256");
        router.get("/:id", () => {});
      `,
    });
    const store = new ResolutionStore();
    const subject = subjectReceiverOf(project, "/items.ts", "get");

    expect(store.subjectConstructionOf(subject, "express", "Router")).toBe(
      null,
    );
  });

  it("asks once for every library, and still counts the files it read", () => {
    const project = projectOf({
      "/routers.ts": `
        import { Router } from "express";
        export function buildItems() {
          return Router();
        }
      `,
      "/items.ts": `
        import { buildItems } from "./routers";
        export const router = buildItems();
        router.get("/:id", () => {});
      `,
    });
    const store = new ResolutionStore();
    const subject = subjectReceiverOf(project, "/items.ts", "get");
    const other = store.subjectConstructionOf(subject, "koa", "Router");
    const sink = createDependencySink();
    const { result, profile } = profileEvaluation(() =>
      withDependencySink(sink, () =>
        store.subjectConstructionOf(subject, "express", "Router"),
      ),
    );

    expect(other).toBeNull();
    expect(result?.getText()).toBe("Router()");
    expect(profile.evaluations).toBe(0);
    expect([...sink.files].sort()).toEqual(["/items.ts", "/routers.ts"]);
  });

  it("asks about a parameter again once a caller is read, whichever library was asked about first", () => {
    const project = projectOf({
      "/mount.ts": `
        export function mount(router: any) {
          router.get("/:id", () => {});
        }
      `,
      "/main.ts": `
        import { Router } from "express";
        import { mount } from "./mount";
        export const items = Router();
        mount(items);
      `,
    });
    const store = new ResolutionStore();
    store.notePossibleCallers([project.getSourceFileOrThrow("/mount.ts")]);
    const subject = subjectReceiverOf(project, "/mount.ts", "get");
    const other = store.subjectConstructionOf(subject, "koa", "Router");
    const early = store.subjectConstructionOf(subject, "express", "Router");
    store.resolveObject(exportValue(project, "/main.ts", "items"));
    const late = store.subjectConstructionOf(subject, "express", "Router");

    expect(other).toBeNull();
    expect(early).toBeNull();
    expect(late?.getText()).toBe("Router()");
  });
});

describe("a binding declared without a value", () => {
  function bindingFor(project: Project, file: string, name: string): Node {
    return project
      .getSourceFileOrThrow(file)
      .getVariableDeclarationOrThrow(name);
  }

  it("resolves to the write when the module makes it straight through", () => {
    const project = projectOf({
      "/mod.ts": `
        function later() { return "later"; }
        let handler;
        handler = later;
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, bindingFor(project, "/mod.ts", "handler")),
    ).toContain('"later"');
  });

  it("resolves to the write under a branch, since the undefined it starts as isn't a write", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const flag: boolean;
        function later() { return "later"; }
        let handler;
        if (flag) { handler = later; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(
      resolvedBody(store, bindingFor(project, "/mod.ts", "handler")),
    ).toContain('"later"');
  });

  it("resolves to nothing when a write under a branch computes the value", () => {
    const project = projectOf({
      "/mod.ts": `
        declare const flag: boolean;
        function later() { return "later"; }
        let handler: any = later;
        if (flag) { handler += 1; }
        export { handler };
      `,
    });
    const store = new ResolutionStore();

    expect(resolvedBody(store, bindingFor(project, "/mod.ts", "handler"))).toBe(
      null,
    );
  });
});

describe("importedNamesOf", () => {
  it("names the library export a project wrapper stands for", () => {
    const project = projectOf({
      "/section.ts": `
        import { Controller } from "@nestjs/common";
        export const Section = (path: string) => Controller(path);
      `,
    });
    const store = new ResolutionStore();
    const wrapper = project
      .getSourceFileOrThrow("/section.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)[0];

    expect(
      store.importedNamesOf(wrapper.getExpression(), ["@nestjs/common"]),
    ).toEqual(["Controller"]);
  });

  it("says nothing about a module nobody asked about", () => {
    const project = projectOf({
      "/section.ts": `
        import { Controller } from "@other/pkg";
        export const Section = (path: string) => Controller(path);
      `,
    });
    const store = new ResolutionStore();
    const wrapper = project
      .getSourceFileOrThrow("/section.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)[0];

    expect(
      store.importedNamesOf(wrapper.getExpression(), ["@nestjs/common"]),
    ).toEqual([]);
  });

  it("asks once for every library, and still counts the files it read", () => {
    const project = projectOf({
      "/section.ts": `
        import { Controller } from "@nestjs/common";
        export const Section = (path: string) => Controller(path);
      `,
      "/items.ts": `
        import { Section } from "./section";
        Section("/items");
      `,
    });
    const store = new ResolutionStore();
    const callee = project
      .getSourceFileOrThrow("/items.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)[0]
      .getExpression();
    const other = store.importedNamesOf(callee, ["@other/pkg"]);
    const sink = createDependencySink();
    const { result, profile } = profileEvaluation(() =>
      withDependencySink(sink, () =>
        store.importedNamesOf(callee, ["@nestjs/common"]),
      ),
    );

    expect(other).toEqual([]);
    expect(result).toEqual(["Controller"]);
    expect(profile.evaluations).toBe(0);
    expect([...sink.files].sort()).toEqual(["/items.ts", "/section.ts"]);
  });
});

describe("importedAsOf", () => {
  /** The callee of the first call in `/effects.ts`. */
  function calleeIn(source: string): Node {
    return projectOf({ "/effects.ts": source })
      .getSourceFileOrThrow("/effects.ts")
      .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression)
      .getExpression();
  }

  it("reads a callee imported under another name as the export it is", () => {
    const callee = calleeIn(`
      import { useEffect as runEffect } from "react";
      export const Title = () => { runEffect(() => {}); return null; };
    `);

    expect(new ResolutionStore().importedAsOf(callee, ["react"])).toEqual([
      "useEffect",
    ]);
  });

  it("reads a default and a namespace import as the whole module", () => {
    const store = new ResolutionStore();

    expect(
      store.importedAsOf(calleeIn(`import React from "react"; React();`), [
        "react",
      ]),
    ).toEqual(["default"]);
    expect(
      store.importedAsOf(calleeIn(`import * as React from "react"; React();`), [
        "react",
      ]),
    ).toEqual(["*"]);
  });

  it.each([
    ["default", 'const send = require("undici").default;'],
    ["request", 'const send = require("undici").request;'],
  ])(
    "reads the %s a variable takes from a package with %s",
    (imported, load) => {
      const callee = calleeIn(`export const run = () => send();\n${load}`);

      expect(new ResolutionStore().importedAsOf(callee, ["undici"])).toEqual([
        imported,
      ]);
    },
  );

  it("answers a callee an import binds without walking into the module it names", () => {
    const callee = calleeIn(`
      import { useEffect } from "react";
      export const Title = () => { useEffect(() => {}); return null; };
    `);

    const { result, profile } = profileEvaluation(() =>
      new ResolutionStore().importedAsOf(callee, ["react"]),
    );

    expect(result).toEqual(["useEffect"]);
    expect(
      profile.rules
        .map((one) => one.head)
        .filter((head) => /^(wanted:)?(reaches|comesFrom)\b/.test(head)),
    ).toEqual([]);
  });
});

describe("a name a project module exports as a const bound to an import", () => {
  /** The callee of the first call in `/app.ts`, over these modules. */
  function calleeOver(files: Record<string, string>): Node {
    return projectOf(files)
      .getSourceFileOrThrow("/app.ts")
      .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression)
      .getExpression();
  }

  const CALLS_MY_EFFECT = `
    import { useMyEffect } from "./hooks";
    useMyEffect(() => {});
  `;

  it("comes from the export the import names", () => {
    const callee = calleeOver({
      "/hooks.ts": `
        import { useEffect } from "react";
        export const useMyEffect = useEffect;
      `,
      "/app.ts": CALLS_MY_EFFECT,
    });
    const store = new ResolutionStore();

    expect(store.importedAsOf(callee, ["react"])).toEqual(["useEffect"]);
    expect(store.importedNamesOf(callee, ["react"])).toEqual(["useEffect"]);
    expect(store.importOriginsOf(callee, ["react"])).toEqual([
      { module: "react", path: ["useEffect"] },
    ]);
  });

  it("comes from the export a renamed import names", () => {
    const callee = calleeOver({
      "/hooks.ts": `
        import { useEffect as runEffect } from "react";
        export const useMyEffect = runEffect;
      `,
      "/app.ts": CALLS_MY_EFFECT,
    });

    expect(new ResolutionStore().importedAsOf(callee, ["react"])).toEqual([
      "useEffect",
    ]);
  });

  it("follows a chain of two modules", () => {
    const callee = calleeOver({
      "/base.ts": `
        import { useEffect } from "react";
        export const baseEffect = useEffect;
      `,
      "/hooks.ts": `
        import { baseEffect } from "./base";
        export const useMyEffect = baseEffect;
      `,
      "/app.ts": CALLS_MY_EFFECT,
    });

    expect(new ResolutionStore().importedAsOf(callee, ["react"])).toEqual([
      "useEffect",
    ]);
  });

  it("does not follow a name the module writes again", () => {
    const callee = calleeOver({
      "/hooks.ts": `
        import { useEffect, useLayoutEffect } from "react";
        export let useMyEffect = useEffect;
        if (process.env.LAYOUT) { useMyEffect = useLayoutEffect; }
      `,
      "/app.ts": CALLS_MY_EFFECT,
    });

    expect(new ResolutionStore().importedAsOf(callee, ["react"])).toEqual([]);
  });
});

describe("a name a project module re-exports from a package that is not installed", () => {
  const MODULES = ["@t3-oss/env-core"];

  function calleeIn(barrel: string, consumer: string): Node {
    const project = projectOf({ "/envLib.ts": barrel, "/env.ts": consumer });
    const call = project
      .getSourceFileOrThrow("/env.ts")
      .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression);
    return call.getExpression();
  }

  it("comes from the package's export for every question the store answers", () => {
    const callee = calleeIn(
      `export { createEnv } from "@t3-oss/env-core";`,
      `import { createEnv } from "./envLib.js";
      export const env = createEnv({});`,
    );
    const store = new ResolutionStore();
    expect(store.importedNamesOf(callee, MODULES)).toEqual(["createEnv"]);
    expect(store.importedAsOf(callee, MODULES)).toEqual(["createEnv"]);
    expect(store.importOriginsOf(callee, MODULES)).toEqual([
      { module: "@t3-oss/env-core", path: ["createEnv"] },
    ]);
  });

  it("comes from the name the package exports when the barrel renames it", () => {
    const callee = calleeIn(
      `export { createEnv as makeEnv } from "@t3-oss/env-core";`,
      `import { makeEnv } from "./envLib.js";
      export const env = makeEnv({});`,
    );
    const store = new ResolutionStore();
    expect(store.importedAsOf(callee, MODULES)).toEqual(["createEnv"]);
    expect(store.importOriginsOf(callee, MODULES)).toEqual([
      { module: "@t3-oss/env-core", path: ["createEnv"] },
    ]);
  });

  it("comes from no package a barrel does not forward to", () => {
    const callee = calleeIn(
      "export function createEnv(options: unknown) { return options; }",
      `import { createEnv } from "./envLib.js";
      export const env = createEnv({});`,
    );
    const store = new ResolutionStore();
    expect(store.importedAsOf(callee, MODULES)).toEqual([]);
    expect(store.importOriginsOf(callee, MODULES)).toEqual([]);
  });
});

describe("a class field", () => {
  function fieldValue(project: Project, file: string, property: string): Node {
    const sourceFile = project.getSourceFileOrThrow(file);
    for (const access of sourceFile.getDescendantsOfKind(
      SyntaxKind.PropertyAccessExpression,
    )) {
      if (
        access.getName() === property &&
        access.getExpression().getKind() === SyntaxKind.ThisKeyword &&
        access.getParent()?.getKind() !== SyntaxKind.BinaryExpression
      ) {
        return access;
      }
    }
    throw new Error(`No read of this.${property} in ${file}`);
  }

  function written(store: ResolutionStore, value: Node): string | null {
    const resolved = store.resolveWrittenValue(value);
    return resolved === null ? null : resolved.getText();
  }

  it("reads a field the constructor sets", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private readonly tableName: string;
          constructor(stage: string) {
            this.tableName = stage + "-orders-v1";
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(written(store, fieldValue(project, "/dao.ts", "tableName"))).toBe(
      'stage + "-orders-v1"',
    );
  });

  it("reads a field its own declaration sets", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private readonly tableName = "orders-v1";
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(written(store, fieldValue(project, "/dao.ts", "tableName"))).toBe(
      '"orders-v1"',
    );
  });

  it("takes the constructor's value over the declaration's, since it runs after", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private tableName = "unset";
          constructor(stage: string) {
            this.tableName = stage + "-orders-v1";
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(written(store, fieldValue(project, "/dao.ts", "tableName"))).toBe(
      'stage + "-orders-v1"',
    );
  });

  it("reads a template literal the constructor builds, which is what a name with a stage prefix is", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private readonly tableName: string;
          constructor(stage: string) {
            this.tableName = \`\${stage}-orders-v1\`;
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(written(store, fieldValue(project, "/dao.ts", "tableName"))).toBe(
      "`${stage}-orders-v1`",
    );
  });

  it("reads nothing from a field the constructor takes straight from a parameter, which says nothing about its value", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private readonly tableName: string;
          constructor(tableName: string) {
            this.tableName = tableName;
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      written(store, fieldValue(project, "/dao.ts", "tableName")),
    ).toBeNull();
  });

  it("reads nothing from a field that a method writes its own parameter to", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private tableName = "orders-v1";
          rename(next: string) {
            this.tableName = next;
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    // Nothing here calls rename, but the class is exported.
    expect(
      written(store, fieldValue(project, "/dao.ts", "tableName")),
    ).toBeNull();
  });

  it("reads nothing from a field two bodies write to different values", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private tableName = "orders-v1";
          rename() {
            this.tableName = "orders-v2";
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      written(store, fieldValue(project, "/dao.ts", "tableName")),
    ).toBeNull();
  });

  it("reads nothing from a field the constructor sets inside a branch", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private tableName: string;
          constructor(stage: string) {
            if (stage === "prod") {
              this.tableName = "orders-prod";
            } else {
              this.tableName = "orders-dev";
            }
          }
          find() {
            return { TableName: this.tableName };
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(
      written(store, fieldValue(project, "/dao.ts", "tableName")),
    ).toBeNull();
  });

  it("keeps two classes' same-named fields apart", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          private readonly tableName: string;
          constructor() {
            this.tableName = "orders-v1";
          }
          find() {
            return { TableName: this.tableName };
          }
        }
        export class InvoicesDao {
          private readonly tableName: string;
          constructor() {
            this.tableName = "invoices-v1";
          }
        }
      `,
    });
    const store = new ResolutionStore();

    expect(written(store, fieldValue(project, "/dao.ts", "tableName"))).toBe(
      '"orders-v1"',
    );
  });
});

// Two files rather than one, because a service takes its dependency as
// an interface and the class behind it lives somewhere else.
const READER = `
  export interface OrdersReader {
    findByCustomer(id: string): Promise<string>;
  }
  export class OrdersDao implements OrdersReader {
    async findByCustomer(id: string): Promise<string> {
      return "orders:" + id;
    }
  }
  export class InvoicesDao implements OrdersReader {
    async findByCustomer(id: string): Promise<string> {
      return "invoices:" + id;
    }
  }
`;

/** The callee of the call a named method makes. */
function calleeIn(project: Project, file: string, method: string): Node {
  const sourceFile = project.getSourceFileOrThrow(file);
  for (const call of sourceFile.getDescendantsOfKind(
    SyntaxKind.CallExpression,
  )) {
    const owner = call.getFirstAncestorByKind(SyntaxKind.MethodDeclaration);
    if (owner?.getName() === method) {
      return call.getExpression();
    }
  }
  throw new Error(`No call inside ${method} in ${file}`);
}

describe("a dependency the constructor was handed", () => {
  function serviceProject(service: string, construction: string): Project {
    return projectOf({
      "/dao.ts": READER,
      "/service.ts": service,
      "/entry.ts": `
        import { OrdersDao, InvoicesDao } from "./dao";
        import { OrdersService } from "./service";
        export const handler = async (id: string) => {
          const service = new OrdersService(${construction});
          return service.forCustomer(id);
        };
      `,
    });
  }

  /**
   * A run reads the file a unit was discovered in before it walks into
   * the service, so the construction site's facts are already there.
   */
  function storeThatRead(project: Project): ResolutionStore {
    const store = new ResolutionStore();
    store.resolveCallable(exportValue(project, "/entry.ts", "handler"));
    return store;
  }

  it("follows a call through a parameter property to the class that was constructed", () => {
    const project = serviceProject(
      `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          constructor(private readonly dao: OrdersReader) {}
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "new OrdersDao()",
    );

    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toContain('"orders:"');
  });

  it("follows a call through a field the constructor assigns", () => {
    const project = serviceProject(
      `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          private readonly dao: OrdersReader;
          constructor(dao: OrdersReader) {
            this.dao = dao;
          }
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "new OrdersDao()",
    );

    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toContain('"orders:"');
  });

  it("follows a call through a field its own declaration constructs", () => {
    const project = serviceProject(
      `
        import { OrdersDao, type OrdersReader } from "./dao";
        export class OrdersService {
          private readonly dao: OrdersReader = new OrdersDao();
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "",
    );

    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toContain('"orders:"');
  });

  it("reads the constructed dependency past a swap that resolves to nothing", () => {
    const project = serviceProject(
      `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          constructor(private dao: OrdersReader) {}
          swap(other: OrdersReader) {
            this.dao = other;
          }
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "new OrdersDao()",
    );

    // swap states its own store, and nothing calls it, so the parameter
    // it writes resolves to nothing and the construction is what is left.
    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toContain('"orders:"');
  });

  it("reads nothing when two construction sites pass different classes", () => {
    const project = projectOf({
      "/dao.ts": READER,
      "/service.ts": `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          constructor(private readonly dao: OrdersReader) {}
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "/entry.ts": `
        import { OrdersDao, InvoicesDao } from "./dao";
        import { OrdersService } from "./service";
        export const handler = async (id: string) => {
          const orders = new OrdersService(new OrdersDao());
          const invoices = new OrdersService(new InvoicesDao());
          return [orders.forCustomer(id), invoices.forCustomer(id)];
        };
      `,
    });

    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toBeNull();
  });

  it("reads nothing when the construction site passes a value it cannot follow", () => {
    const project = serviceProject(
      `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          constructor(private readonly dao: OrdersReader) {}
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
      "JSON.parse(id) as OrdersReader",
    );

    expect(
      resolvedBody(
        storeThatRead(project),
        calleeIn(project, "/service.ts", "forCustomer"),
      ),
    ).toBeNull();
  });
});

describe("a dependency a factory built", () => {
  function factoryProject(factory: string, made: string): Project {
    return projectOf({
      "/dao.ts": READER,
      "/factory.ts": factory,
      "/entry.ts": `
        import { makeDao } from "./factory";
        import { OrdersService } from "./service";
        export const handler = async (id: string) => {
          const service = new OrdersService(${made});
          return service.forCustomer(id);
        };
      `,
      "/service.ts": `
        import type { OrdersReader } from "./dao";
        export class OrdersService {
          constructor(private readonly dao: OrdersReader) {}
          async forCustomer(id: string) {
            return this.dao.findByCustomer(id);
          }
        }
      `,
    });
  }

  /**
   * The entry file goes in as the second file to walk out from, which is
   * what the closure hands in: nothing service.ts imports says where the
   * factory it was handed lives.
   */
  function daoFrom(project: Project): string | null {
    const resolved = new ResolutionStore().resolveCallable(
      calleeIn(project, "/service.ts", "forCustomer"),
      project.getSourceFileOrThrow("/entry.ts"),
    );
    return resolved === null ? null : resolved.getText().replace(/\s+/g, " ");
  }

  it("follows a call to the class a factory returns, with the return type declared", () => {
    expect(
      daoFrom(
        factoryProject(
          `
            import { OrdersDao, type OrdersReader } from "./dao";
            export function makeDao(): OrdersReader {
              return new OrdersDao();
            }
          `,
          "makeDao()",
        ),
      ),
    ).toContain('"orders:"');
  });

  it("follows the same call when the factory's return type is inferred", () => {
    expect(
      daoFrom(
        factoryProject(
          `
            import { OrdersDao } from "./dao";
            export function makeDao() {
              return new OrdersDao();
            }
          `,
          "makeDao()",
        ),
      ),
    ).toContain('"orders:"');
  });

  it("follows a call through a factory that returns a factory", () => {
    expect(
      daoFrom(
        factoryProject(
          `
            import { OrdersDao, type OrdersReader } from "./dao";
            export function makeDao(): () => OrdersReader {
              return () => new OrdersDao();
            }
          `,
          "makeDao()()",
        ),
      ),
    ).toContain('"orders:"');
  });

  it("reads nothing when the factory returns a value it cannot follow", () => {
    expect(
      daoFrom(
        factoryProject(
          `
            import type { OrdersReader } from "./dao";
            export function makeDao(): OrdersReader {
              return JSON.parse(process.env.DAO ?? "") as OrdersReader;
            }
          `,
          "makeDao()",
        ),
      ),
    ).toBeNull();
  });

  it("reads nothing when two factories return different classes", () => {
    expect(
      daoFrom(
        factoryProject(
          `
            import { InvoicesDao, OrdersDao, type OrdersReader } from "./dao";
            export function makeDao(): OrdersReader {
              return process.env.MODE === "orders"
                ? new OrdersDao()
                : new InvoicesDao();
            }
          `,
          "makeDao()",
        ),
      ),
    ).toBeNull();
  });
});

describe("argumentsPassedTo", () => {
  function passedTo(
    files: Record<string, string>,
    name: string,
  ): Array<{ call: string; argument: string }> {
    const project = projectOf(files);
    const store = new ResolutionStore();
    return store
      .argumentsPassedTo(firstParameterOf(project, "/wrapper.ts", name))
      .map((one) => ({
        call: one.call.getText().replace(/\s+/g, " "),
        argument: one.argument.getText(),
      }));
  }

  it("gives each call of the function and the argument it wrote", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export function send(body: unknown) { return body; }",
          "/one.ts": `
            import { send } from "./wrapper";
            export const first = () => send("hello");
          `,
          "/two.ts": `
            import { send } from "./wrapper";
            export const second = () => send("goodbye");
          `,
        },
        "send",
      ).sort((a, b) => a.argument.localeCompare(b.argument)),
    ).toEqual([
      { call: 'send("goodbye")', argument: '"goodbye"' },
      { call: 'send("hello")', argument: '"hello"' },
    ]);
  });

  it("finds the callers of a function written as a name given an arrow", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export const send = (body: unknown) => body;",
          "/one.ts": `
            import { send } from "./wrapper";
            export const first = () => send("hello");
          `,
        },
        "send",
      ),
    ).toEqual([{ call: 'send("hello")', argument: '"hello"' }]);
  });

  it("finds a caller that reaches the function through a barrel", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export function send(body: unknown) { return body; }",
          "/index.ts": `export { send } from "./wrapper";`,
          "/one.ts": `
            import { send } from "./index";
            export const first = () => send("hello");
          `,
        },
        "send",
      ),
    ).toEqual([{ call: 'send("hello")', argument: '"hello"' }]);
  });

  it("gives back nothing for a function nothing in the run calls", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export function send(body: unknown) { return body; }",
        },
        "send",
      ),
    ).toEqual([]);
  });

  it("keeps the argument as it was written rather than settling it", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export function send(body: unknown) { return body; }",
          "/one.ts": `
            import { send } from "./wrapper";
            const payload = { id: 1 };
            export const first = () => send(payload);
          `,
        },
        "send",
      ),
    ).toEqual([{ call: "send(payload)", argument: "payload" }]);
  });

  it("finds a caller written in a function its file does not export", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": "export function send(body: unknown) { return body; }",
          "/one.ts": `
            import { send } from "./wrapper";
            const first = () => send("hello");
            if (process.argv.length > 2) {
              first();
            }
          `,
        },
        "send",
      ),
    ).toEqual([{ call: 'send("hello")', argument: '"hello"' }]);
  });

  it("finds a caller in the function's own file", () => {
    expect(
      passedTo(
        {
          "/wrapper.ts": `
            export function send(body: unknown) { return body; }
            function greet() { return send("hello"); }
            if (process.argv.length > 2) {
              greet();
            }
          `,
        },
        "send",
      ),
    ).toEqual([{ call: 'send("hello")', argument: '"hello"' }]);
  });
});

describe("callsLeadingTo", () => {
  function leadingTo(files: Record<string, string>, call: string): string[] {
    const project = projectOf(files);
    const asked = project
      .getSourceFiles()
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
      .find((one) => one.getText().startsWith(call));
    if (asked === undefined) {
      throw new Error(`fixture has no call ${call}`);
    }
    return new ResolutionStore()
      .callsLeadingTo(asked)
      .map((one) => one.getText().replace(/\s+/g, " "));
  }

  it("follows a helper out to the file that calls it", () => {
    expect(
      leadingTo(
        {
          "/routes.ts": `
            export function registerRoutes(app: any) { app.get("/items", list); }
            declare function list(): void;
          `,
          "/main.ts": `
            import { registerRoutes } from "./routes";
            declare const app: any;
            function start() { registerRoutes(app); }
            start();
          `,
        },
        "app.get",
      ),
    ).toEqual(['app.get("/items", list)', "registerRoutes(app)", "start()"]);
  });

  it("follows a method out to every method of the class that calls it", () => {
    expect(
      leadingTo(
        {
          "/server.ts": `
            declare const app: any;
            export class Server {
              constructor() { this.settings(); }
              configure() { this.settings(); }
              settings() { app.get("/settings", () => {}); }
            }
          `,
        },
        "app.get",
      ),
    ).toEqual([
      "this.settings()",
      "this.settings()",
      'app.get("/settings", () => {})',
    ]);
  });

  it("follows an override out to the base class method that calls it on this", () => {
    expect(
      leadingTo(
        {
          "/base.ts": `
            export declare const app: any;
            export abstract class Base {
              start() { app.get("/health", () => {}); this.configure(); }
              configure() {}
            }
          `,
          "/server.ts": `
            import { app, Base } from "./base";
            export class Server extends Base {
              configure() { app.use(() => {}); }
            }
          `,
          "/main.ts": `
            import { Server } from "./server";
            new Server().start();
          `,
        },
        "app.use",
      ),
    ).toEqual([
      "new Server().start()",
      "app.use(() => {})",
      "this.configure()",
    ]);
  });
});

describe("a value a caller passed, whatever was asked before it", () => {
  // The caller is a function the file does not export, run from a block
  // at the top of its file, so nothing the file exports reaches it.
  const MENU = {
    "/menu.ts": `
      export interface MenuActions { openApp: () => void }
      export function buildMenu(actions: MenuActions) {
        return [{ label: "Open", click: () => actions.openApp() }];
      }
    `,
    "/main.ts": `
      import { buildMenu } from "./menu";
      const showApp = () => { console.log("shown"); };
      const refreshMenu = () => buildMenu({ openApp: showApp });
      if (process.argv.length > 2) {
        setTimeout(() => refreshMenu(), 0);
      }
    `,
  };

  function openAppIn(project: Project): Node {
    const read = project
      .getSourceFileOrThrow("/menu.ts")
      .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
      .find((node) => node.getText() === "actions.openApp");
    if (read === undefined) {
      throw new Error("No actions.openApp in /menu.ts");
    }
    return read;
  }

  /** States the calls `/main.ts` makes outside every function, as a reader of a module's calls does. */
  function stateModuleCalls(project: Project, store: ResolutionStore): void {
    const access = store.factAccess();
    project
      .getSourceFileOrThrow("/main.ts")
      .forEachDescendant((node, traversal) => {
        if (Node.isFunctionLikeDeclaration(node)) {
          traversal.skip();
          return;
        }
        if (Node.isCallExpression(node)) {
          access.state(node);
        }
      });
  }

  it("follows a parameter to the argument a caller nothing exports passed", () => {
    const project = projectOf(MENU);
    const store = new ResolutionStore();

    expect(resolvedBody(store, openAppIn(project))).toBe(
      '() => { console.log("shown"); }',
    );
  });

  it("gives the same answer after a reader stated the caller's file", () => {
    const project = projectOf(MENU);
    const cold = new ResolutionStore();
    const warm = new ResolutionStore();
    stateModuleCalls(project, warm);

    expect(resolvedBody(warm, openAppIn(project))).toBe(
      resolvedBody(cold, openAppIn(project)),
    );
  });

  it("says the caller's file went into the answer", () => {
    const project = projectOf(MENU);
    const store = new ResolutionStore();
    const sink = createDependencySink();

    withDependencySink(sink, () => store.resolveCallable(openAppIn(project)));

    expect([...sink.files]).toContain("/main.ts");
  });
});

describe("an import origin, whatever was asked before it", () => {
  const LOADERS = {
    "/reader.ts": "export function readFile(path: string) { return path; }",
    "/contract.ts": `
      import { randomUUID } from "node:crypto";
      const LOADERS: Record<string, (path: string) => Promise<string>> = {
        openapi: async (path) => {
          const mod = await import("./reader.js");
          return mod.readFile(path);
        },
      };
      export async function readContract(from: string, path: string) {
        return LOADERS[from](path + randomUUID());
      }
    `,
  };

  function calleeIn(project: Project, text: string): Node {
    const callee = project
      .getSourceFileOrThrow("/contract.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => call.getExpression())
      .find((one) => one.getText() === text);
    if (callee === undefined) {
      throw new Error(`No call of ${text} in /contract.ts`);
    }
    return callee;
  }

  function readFileOrigin(store: ResolutionStore, project: Project): unknown {
    return store.importOriginsOf(calleeIn(project, "mod.readFile"), [
      "/reader.ts",
    ]);
  }

  it("gives a dynamic import's member the export it names", () => {
    const project = projectOf(LOADERS);

    expect(readFileOrigin(new ResolutionStore(), project)).toEqual([
      { module: "/reader.ts", path: ["readFile"] },
    ]);
  });

  it("gives the same origin after a question about another callee read the file", () => {
    const project = projectOf(LOADERS);
    const store = new ResolutionStore();
    store.importedAsOf(calleeIn(project, "randomUUID"), ["node:timers"]);

    expect(readFileOrigin(store, project)).toEqual([
      { module: "/reader.ts", path: ["readFile"] },
    ]);
  });
});

describe("callsPassing", () => {
  function passing(
    files: Record<string, string>,
    name: string,
  ): Array<{ call: string; argument: string }> {
    const project = projectOf(files);
    const store = new ResolutionStore();
    return store
      .callsPassing(firstParameterOf(project, "/wrapper.ts", name))
      .map((one) => ({
        call: one.call.getText().replace(/\s+/g, " "),
        argument: one.argument.getText(),
      }));
  }

  it("gives every call in the parameter's own body that hands it on", () => {
    expect(
      passing(
        {
          "/wrapper.ts": `
            declare function readA(key: string): string;
            declare function readB(key: string): string;
            export function wrap(name: string) {
              readA(name);
              return readB(name);
            }
          `,
        },
        "wrap",
      ).sort((a, b) => a.call.localeCompare(b.call)),
    ).toEqual([
      { call: "readA(name)", argument: "name" },
      { call: "readB(name)", argument: "name" },
    ]);
  });

  it("gives back nothing for a parameter no call in the body passes on", () => {
    expect(
      passing(
        {
          "/wrapper.ts": `
            export function wrap(name: string) {
              return name.length;
            }
          `,
        },
        "wrap",
      ),
    ).toEqual([]);
  });

  it("finds a call made from a closure nested in the parameter's function", () => {
    expect(
      passing(
        {
          "/wrapper.ts": `
            declare function read(key: string): string;
            export function wrap(name: string) {
              return () => read(name);
            }
          `,
        },
        "wrap",
      ),
    ).toEqual([{ call: "read(name)", argument: "name" }]);
  });

  it("leaves out an argument that only spells the parameter's name, not a reference to it", () => {
    expect(
      passing(
        {
          "/wrapper.ts": `
            declare function log(message: string): void;
            export function wrap(name: string) {
              log("name");
            }
          `,
        },
        "wrap",
      ),
    ).toEqual([]);
  });
});

describe("returnsCall", () => {
  /** Whether `outer` in /mod.ts hands back the call written as `text`. */
  function handsBack(source: string, text: string): boolean {
    const project = projectOf({ "/mod.ts": source });
    const sourceFile = project.getSourceFileOrThrow("/mod.ts");
    const outer = sourceFile.getFunctionOrThrow("outer");
    const call = outer
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getText() === text);
    if (call === undefined) {
      throw new Error(`No call written as ${text}`);
    }
    return new ResolutionStore().returnsCall(outer, call);
  }

  it("says yes to a call the function returns outright", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         export function outer() { return inner(); }`,
        "inner()",
      ),
    ).toBe(true);
  });

  it("says yes to a call the function wrote into a name first", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         export function outer() { const result = inner(); return result; }`,
        "inner()",
      ),
    ).toBe(true);
  });

  it("says no to a call whose result the function keeps to itself", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         export function outer() { inner(); return 1; }`,
        "inner()",
      ),
    ).toBe(false);
  });

  it("says no when a function outside the run is given the result", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         declare function log<T>(value: T): T;
         export function outer() { return log(inner()); }`,
        "inner()",
      ),
    ).toBe(false);
  });

  it("says yes when a function in the run hands the result on", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         function log<T>(value: T): T { return value; }
         export function outer() { return log(inner()); }`,
        "inner()",
      ),
    ).toBe(true);
  });

  it("says no to a call a closure inside it returns rather than it", () => {
    expect(
      handsBack(
        `declare function inner(): number;
         export function outer() { return () => inner(); }`,
        "inner()",
      ),
    ).toBe(false);
  });

  it("says yes to each arm of a conditional the function returns, however deep", () => {
    const source = `declare function sow(): number;
       declare function reap(): number;
       declare function fallow(): number;
       export function outer(ripe: boolean, wet: boolean) {
         return ripe ? reap() : wet ? sow() : fallow();
       }`;
    expect(handsBack(source, "reap()")).toBe(true);
    expect(handsBack(source, "sow()")).toBe(true);
    expect(handsBack(source, "fallow()")).toBe(true);
  });

  it("says no to a call a conditional only tests", () => {
    expect(
      handsBack(
        `declare function ripe(): boolean;
         export function outer() { return ripe() ? 1 : 0; }`,
        "ripe()",
      ),
    ).toBe(false);
  });
});

describe("copiesReturned", () => {
  /** The properties each copy of the call written as `text` that `outer` in /mod.ts returns writes in place. */
  function copies(source: string, text: string): (string | null)[][] {
    const project = projectOf({ "/mod.ts": source });
    const sourceFile = project.getSourceFileOrThrow("/mod.ts");
    const outer = sourceFile.getFunctionOrThrow("outer");
    const call = outer
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getText() === text);
    if (call === undefined) {
      throw new Error(`No call written as ${text}`);
    }
    return new ResolutionStore().copiesReturned(outer, call);
  }

  const HARVEST =
    "declare function harvest(): Promise<{ crop: number; yield: number }>;";

  it("gives the properties a spread copy of the awaited result writes over", () => {
    expect(
      copies(
        `${HARVEST}
         export async function outer() {
           const result = await harvest();
           return { ...result, crop: result.crop + 1 };
         }`,
        "harvest()",
      ),
    ).toEqual([["crop"]]);
    expect(
      copies(
        `${HARVEST}
         export async function outer() {
           return { ...(await harvest()), crop: 0 };
         }`,
        "harvest()",
      ),
    ).toEqual([["crop"]]);
  });

  it("gives no properties for a copy that writes none, kept in a name first", () => {
    expect(
      copies(
        `${HARVEST}
         export async function outer() {
           const result = await harvest();
           const copy = { ...result };
           return copy;
         }`,
        "harvest()",
      ),
    ).toEqual([[]]);
  });

  it("gives a computed property as null, and reads each arm of a conditional", () => {
    const found = copies(
      `${HARVEST}
       export async function outer(key: string, ripe: boolean) {
         const result = await harvest();
         return ripe ? { ...result, [key]: 0 } : { ...result, yield: 0 };
       }`,
      "harvest()",
    );
    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining([[null], ["yield"]]));
  });

  it("gives nothing for an object that spreads something else, or returns the call itself", () => {
    expect(
      copies(
        `${HARVEST}
         declare const stored: { crop: number };
         export async function outer() {
           await harvest();
           return { ...stored, crop: 1 };
         }`,
        "harvest()",
      ),
    ).toEqual([]);
    expect(
      copies(
        `${HARVEST}
         export function outer() { return harvest(); }`,
        "harvest()",
      ),
    ).toEqual([]);
  });
});

describe("a method read off what a declared return type names", () => {
  it("resolves to the method that class declares", () => {
    const project = projectOf({
      "/dao.ts": `
        export class OrdersDao {
          async findByCustomer(id: string) {
            return "orders:" + id;
          }
        }
      `,
      "/registry.ts": `
        import { OrdersDao } from "./dao";
        export declare function ordersDao(): OrdersDao;
      `,
      "/entry.ts": `
        import { ordersDao } from "./registry";
        export const handler = async (id: string) => {
          const dao = ordersDao();
          return dao.findByCustomer(id);
        };
      `,
    });

    const callee = project
      .getSourceFileOrThrow("/entry.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => call.getExpression())
      .find((expression) => expression.getText().endsWith("findByCustomer"));
    expect(callee, "the method call was not found").toBeDefined();

    expect(resolvedBody(new ResolutionStore(), callee as Node)).toContain(
      '"orders:"',
    );
  });
});

describe("a method a subclass overrides", () => {
  const CLASSES = `
    class Repository {
      save() { return "base"; }
    }
    class Accounts extends Repository {
      save() { return "accounts"; }
    }
  `;

  /** The callee of the one `save()` call written in `/mod.ts`. */
  function saveCallee(project: Project): Node {
    const callee = project
      .getSourceFileOrThrow("/mod.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => call.getExpression())
      .find((expression) => expression.getText().endsWith(".save"));
    if (callee === undefined) {
      throw new Error("the save call was not found");
    }
    return callee;
  }

  it("resolves to the subclass's own method for a receiver with no type", () => {
    const project = projectOf({
      "/mod.ts": `${CLASSES}
        // biome-ignore lint: the receiver is untyped on purpose
        function persist(repository) { return repository.save(); }
        export const run = () => persist(new Accounts());
      `,
    });

    expect(resolvedBody(new ResolutionStore(), saveCallee(project))).toBe(
      'save() { return "accounts"; }',
    );
  });

  it("resolves an inherited override to the class between, not to the base", () => {
    const project = projectOf({
      "/mod.ts": `${CLASSES}
        class AuditedAccounts extends Accounts {}
        // biome-ignore lint: the receiver is untyped on purpose
        function persist(repository) { return repository.save(); }
        export const run = () => persist(new AuditedAccounts());
      `,
    });

    expect(resolvedBody(new ResolutionStore(), saveCallee(project))).toBe(
      'save() { return "accounts"; }',
    );
  });

  it("resolves to nothing for a receiver that can be the base or the subclass", () => {
    const project = projectOf({
      "/mod.ts": `${CLASSES}
        // biome-ignore lint: the receiver is untyped on purpose
        function persist(repository) { return repository.save(); }
        export const run = () => [persist(new Accounts()), persist(new Repository())];
      `,
    });

    expect(resolvedBody(new ResolutionStore(), saveCallee(project))).toBeNull();
  });
});

describe("a method a base class calls on this", () => {
  /** The calls written in the base class's file that lead to the `app.use` call in a subclass. */
  function baseCallsLeadingToUse(files: Record<string, string>): string[] {
    const project = projectOf(files);
    const used = project
      .getSourceFiles()
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
      .find((one) => one.getText().startsWith("app.use"));
    if (used === undefined) {
      throw new Error("fixture has no app.use call");
    }
    return new ResolutionStore()
      .callsLeadingTo(used)
      .filter((call) => call.getSourceFile().getFilePath() === "/base.ts")
      .map((call) => call.getText());
  }

  const SUBCLASS = `
    import { app, Base } from "./base";
    export class Server extends Base {
      configure() { app.use(() => {}); }
    }
  `;

  it("reaches an override from the base class's call on this", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export class Base {
            start() { this.configure(); }
            configure() {}
          }
        `,
        "/server.ts": SUBCLASS,
      }),
    ).toEqual(["this.configure()"]);
  });

  it("reaches the override of an abstract method", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export abstract class Base {
            start() { this.configure(); }
            abstract configure(): void;
          }
        `,
        "/server.ts": SUBCLASS,
      }),
    ).toEqual(["this.configure()"]);
  });

  it("reaches an override two classes down", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export abstract class Base {
            start() { this.configure(); }
            abstract configure(): void;
          }
        `,
        "/middle.ts": `
          import { Base } from "./base";
          export abstract class Middle extends Base {}
        `,
        "/server.ts": `
          import { app } from "./base";
          import { Middle } from "./middle";
          export class Server extends Middle {
            configure() { app.use(() => {}); }
          }
        `,
      }),
    ).toEqual(["this.configure()"]);
  });

  it("reaches no override from a call on super", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export class Root {
            configure() {}
          }
          export class Base extends Root {
            configure() { super.configure(); }
          }
        `,
        "/server.ts": SUBCLASS,
      }),
    ).toEqual([]);
  });

  it("reaches no subclass's method of the same #private name", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export class Base {
            start() { this.#configure(); }
            #configure() {}
          }
        `,
        "/server.ts": `
          import { app, Base } from "./base";
          export class Server extends Base {
            #configure() { app.use(() => {}); }
          }
        `,
      }),
    ).toEqual([]);
  });

  it("reaches no other class's method from a call on a private one", () => {
    expect(
      baseCallsLeadingToUse({
        "/base.ts": `
          export declare const app: any;
          export class Base {
            start() { this.configure(); }
            private configure() {}
          }
        `,
        "/server.ts": `
          import { app, Base } from "./base";
          export class Server extends Base {
            other() {}
          }
          export class Unrelated {
            configure() { app.use(() => {}); }
          }
        `,
      }),
    ).toEqual([]);
  });

  it("reads a value off this as the class's own member, whatever a subclass overrides", () => {
    const project = projectOf({
      "/base.ts": `
        export declare const app: any;
        export class Base {
          start() { this.configure(); }
          configure() {}
        }
      `,
      "/server.ts": SUBCLASS,
    });
    const callee = project
      .getSourceFileOrThrow("/base.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => call.getExpression())
      .find((one) => one.getText() === "this.configure");
    expect(
      new ResolutionStore()
        .resolveCallableSources(callee as Node)
        .map((one) => one.getText()),
    ).toEqual(["configure() {}"]);
  });
});

describe("reading a value under one construction", () => {
  const RESOURCE = `
    export class Resource {
      constructor(private base: string) {}
      list() { return this.base; }
    }
  `;

  function readUnderEachSite(files: Record<string, string>): string[] {
    const project = projectOf(files);
    const cls = project
      .getSourceFileOrThrow("/resource.ts")
      .getClassOrThrow("Resource");
    const read = cls
      .getMethodOrThrow("list")
      .getFirstDescendantByKindOrThrow(SyntaxKind.PropertyAccessExpression);
    const store = new ResolutionStore();
    store.notePossibleCallers(project.getSourceFiles());
    return store
      .constructionSitesOf(cls)
      .map((site) => store.resolveEvaluatedValueUnder(read, site)?.getText())
      .map((written) => written ?? "nothing")
      .sort();
  }

  it("gives each construction its own literal", () => {
    expect(
      readUnderEachSite({
        "/resource.ts": RESOURCE,
        "/app.ts": `
          import { Resource } from "./resource.js";
          export const users = new Resource("/users");
          export const orders = new Resource("/orders");
        `,
      }),
    ).toEqual(['"/orders"', '"/users"']);
  });

  it("gives nothing for a field the constructor writes twice", () => {
    expect(
      readUnderEachSite({
        "/resource.ts": `
          export class Resource {
            base: string;
            constructor(flag: boolean) {
              if (flag) { this.base = "/users"; } else { this.base = "/orders"; }
            }
            list() { return this.base; }
          }
        `,
        "/app.ts": `
          import { Resource } from "./resource.js";
          export const either = new Resource(true);
        `,
      }),
    ).toEqual(["nothing"]);
  });

  it.each([
    [
      "a method call written as a statement",
      `class Orders {
         constructor(private client: Client) {}
         list() { this.client.send("/orders"); }
       }
       export const client = new Client();
       export const orders = new Orders(client);`,
    ],
    // The question without a site never looks for what the receiver is.
    [
      "a call on a receiver that only the question under the site looks for",
      `namespace Clients { export const orders = new Client(); }
       export function list() { Clients.orders.send("/orders"); }`,
    ],
  ])("follows %s to the argument it passes", (_, calling) => {
    const project = projectOf({
      "/client.ts": `
        export class Client {
          send(path: string) { return path; }
        }
      `,
      "/app.ts": `import { Client } from "./client.js"; ${calling}`,
    });
    const cls = project
      .getSourceFileOrThrow("/client.ts")
      .getClassOrThrow("Client");
    const read = cls
      .getMethodOrThrow("send")
      .getFirstDescendantByKindOrThrow(SyntaxKind.ReturnStatement)
      .getExpressionOrThrow();
    const store = new ResolutionStore();
    store.notePossibleCallers(project.getSourceFiles());

    expect(
      store
        .constructionSitesOf(cls)
        .map((site) => store.resolveEvaluatedValueUnder(read, site)?.getText()),
    ).toEqual(['"/orders"']);
  });

  it("does not find a construction for a class nothing builds", () => {
    const project = projectOf({ "/resource.ts": RESOURCE });
    const cls = project
      .getSourceFileOrThrow("/resource.ts")
      .getClassOrThrow("Resource");

    expect(new ResolutionStore().constructionSitesOf(cls)).toEqual([]);
  });
});

describe("isEnvironmentValue", () => {
  /** The first argument of the `parse(...)` call written in `/config.ts`. */
  function parsedValue(project: Project): Node {
    const call = project
      .getSourceFileOrThrow("/config.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getExpression().getText().endsWith("parse"));
    const argument = call?.getArguments()[0];
    if (argument === undefined) {
      throw new Error("No parse call with an argument in /config.ts");
    }
    return argument;
  }

  function asksAbout(files: Record<string, string>): boolean {
    const project = projectOf(files);
    const store = new ResolutionStore([], ["process.env"]);
    store.notePossibleCallers(project.getSourceFiles());
    return store.isEnvironmentValue(parsedValue(project));
  }

  it("says yes to the environment written out at the call", () => {
    expect(
      asksAbout({
        "/config.ts": "export const config = parse(process.env);",
      }),
    ).toBe(true);
  });

  it("says yes to a name declared as the environment", () => {
    expect(
      asksAbout({
        "/config.ts": `
          const source = process.env;
          export const config = parse(source);
        `,
      }),
    ).toBe(true);
  });

  it("says yes to a parameter a caller two calls away fills", () => {
    expect(
      asksAbout({
        "/config.ts": "export function load(source) { return parse(source); }",
        "/middle.ts": `
          import { load } from "./config.js";
          export function start(source) { return load(source); }
        `,
        "/entry.ts": `
          import { start } from "./middle.js";
          export const config = start(process.env);
        `,
      }),
    ).toBe(true);
  });

  it("says yes to a parameter whose own default is the environment", () => {
    expect(
      asksAbout({
        "/config.ts": `
          export function load(source = process.env) { return parse(source); }
        `,
      }),
    ).toBe(true);
  });

  it("says no to a name declared as something else", () => {
    expect(
      asksAbout({
        "/config.ts": `
          const source = { ORDERS_URL: "http://orders" };
          export const config = parse(source);
        `,
      }),
    ).toBe(false);
  });

  it("says no to a parameter every caller hands something else", () => {
    expect(
      asksAbout({
        "/config.ts": "export function load(source) { return parse(source); }",
        "/entry.ts": `
          import { load } from "./config.js";
          export const config = load({ ORDERS_URL: "http://orders" });
        `,
      }),
    ).toBe(false);
  });
});

describe("resolveCalledFunction", () => {
  /** The function a call through the callee of the last call in /use.ts runs. */
  function calledBody(files: Record<string, string>): string | null {
    const project = projectOf(files);
    const calls = project
      .getSourceFileOrThrow("/use.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression);
    const last = calls[calls.length - 1];
    if (last === undefined) {
      throw new Error("No call in /use.ts");
    }
    const resolved = new ResolutionStore().resolveCalledFunction(
      last.getExpression(),
    );
    return resolved === null ? null : resolved.getText().replace(/\s+/g, " ");
  }

  it("runs the function a name written as a factory call was handed back", () => {
    expect(
      calledBody({
        "/nav.ts":
          "export const useNavigator = () => (url: string) => { go(url); };",
        "/use.ts": `
          import { useNavigator } from "./nav";
          export function page() { const navigate = useNavigator(); navigate("/orders"); }
        `,
      }),
    ).toContain("go(url)");
  });

  it("runs the function a factory's returned wrapper call unwraps", () => {
    expect(
      calledBody({
        "/wrap.ts": `
          export const guard = (fn: (id: number) => void) => (id: number) => Promise.resolve(fn(id)).catch(() => {});
          export const useOrders = (table: string) => guard(async (id: number) => { load(table, id); });
        `,
        "/use.ts": `
          import { useOrders } from "./wrap";
          export function route() { const handler = useOrders("orders"); handler(1); }
        `,
      }),
    ).toContain("load(table, id)");
  });

  it("runs the function a name comes down to before anything a call gives back", () => {
    expect(
      calledBody({
        "/use.ts": `
          const guard = (fn: () => void) => () => fn();
          const job = () => { run(); };
          export function route() { const handler = guard(job); handler(); }
        `,
      }),
    ).toBe("() => { run(); }");
  });
});

describe("a constructor parameter a decorator supplies", () => {
  const INJECT_REPOSITORY = { module: "@acme/orm", name: "InjectRepository" };

  /** What the receiver of the `find` call in `/service.ts` is written as. */
  function writtenReceiver(
    service: string,
    suppliers: Array<{ module: string; name: string }>,
  ): string | undefined {
    const project = projectOf({
      "/order.ts": "export class Order {}",
      "/service.ts": service,
    });
    const find = project
      .getSourceFileOrThrow("/service.ts")
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((call) => call.getExpression().getText().endsWith(".find"));
    const callee = find?.getExpression();
    if (callee === undefined || !Node.isPropertyAccessExpression(callee)) {
      throw new Error("No find call on a receiver in /service.ts");
    }
    const store = new ResolutionStore([], [], undefined, suppliers);
    return store.resolveWrittenValue(callee.getExpression())?.getText();
  }

  const PARAMETER_PROPERTY = `
    import { InjectRepository } from "@acme/orm";
    import { Order } from "./order";
    export class Orders {
      constructor(@InjectRepository(Order) private readonly orders: any) {}
      list() { return this.orders.find(); }
    }
  `;

  it("reads a parameter property as the decorator's call", () => {
    expect(writtenReceiver(PARAMETER_PROPERTY, [INJECT_REPOSITORY])).toBe(
      "InjectRepository(Order)",
    );
  });

  it("reads a field assigned from the parameter the same way", () => {
    expect(
      writtenReceiver(
        `
          import { InjectRepository } from "@acme/orm";
          import { Order } from "./order";
          export class Orders {
            private readonly orders: any;
            constructor(@InjectRepository(Order) orders: any) { this.orders = orders; }
            list() { return this.orders.find(); }
          }
        `,
        [INJECT_REPOSITORY],
      ),
    ).toBe("InjectRepository(Order)");
  });

  it("leaves the parameter alone when no pack says the decorator supplies it", () => {
    expect(writtenReceiver(PARAMETER_PROPERTY, [])).toBeUndefined();
  });
});

describe("a JavaScript file in a project that does not allow JavaScript", () => {
  const INITIALIZER = `
    export default {
      initialize(owner) {
        this.handler = () => owner.reload();
        window.addEventListener("pageshow", this.handler);
      },
    };
  `;

  it("is never read for facts, since the compiler leaves it unbound", () => {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { ...testCompilerOptions, allowJs: false },
    });
    project.createSourceFile("/initializer.js", INITIALIZER);
    project.createSourceFile(
      "/app.ts",
      `import initializer from "./initializer.js";\nexport const start = initializer.initialize;\n`,
    );
    const store = new ResolutionStore();

    expect(() =>
      store.resolveCallable(exportValue(project, "/app.ts", "start")),
    ).not.toThrow();
  });
});

describe("the facts the store states for a node asked about", () => {
  const SOURCE = `
    declare function track(name: string): void;

    function Row({ id }: { id: string }) {
      track(id);
      return <li>{id}</li>;
    }

    class Panel {
      open() {
        track("open");
      }
    }

    export function List({ ids }: { ids: string[] }) {
      return <ul>{ids.map((id) => <Row id={id} />)}</ul>;
    }
  `;

  /** The calls the facts say `node`'s own body makes, as source text. */
  function callsStatedFor(node: Node): string[] {
    const store = new ResolutionStore();
    const access = store.factAccess();
    access.state(node);
    const key = nodeId(node);
    expect(access.db.lookup("func", 0, key)).toHaveLength(1);
    return access.db
      .lookup("makesCall", 0, key)
      .map((row) => access.nodeOf(String(row[1]))?.getText() ?? "");
  }

  it("states a function declaration that only a JSX tag refers to", () => {
    const file = projectOf({ "/list.tsx": SOURCE }).getSourceFileOrThrow(
      "/list.tsx",
    );

    expect(callsStatedFor(file.getFunctionOrThrow("Row"))).toEqual([
      "track(id)",
    ]);
  });

  it("states a method of a class nothing exports or refers to", () => {
    const file = projectOf({ "/list.tsx": SOURCE }).getSourceFileOrThrow(
      "/list.tsx",
    );
    const open = file.getClassOrThrow("Panel").getMethodOrThrow("open");

    expect(callsStatedFor(open)).toEqual(['track("open")']);
  });
});

describe("the writes to a path the packs watch", () => {
  const WATCHING = {
    ...NO_RUNTIME_SPELLINGS,
    watchedWrites: [["defaults", "baseURL"]],
  };

  function writesIn(files: Record<string, string>): {
    store: ResolutionStore;
    through: string[];
  } {
    const project = projectOf(files);
    const store = new ResolutionStore([], [], WATCHING);
    store.readWatchedWrites(project.getSourceFiles());
    const access = store.factAccess();
    const through = store
      .watchedWritesThrough(["defaults", "baseURL"])
      .map((key) => access.nodeOf(key)?.getText() ?? "")
      .sort();
    return { store, through };
  }

  it("finds a write at the top level, under a block, and inside a callback, and not a read or a test's write", () => {
    const { store, through } = writesIn({
      "/panel.test.ts": "harness.defaults.baseURL = 'http://localhost';\n",
      "/setup.ts": "axios.defaults.baseURL = process.env.API_URL;\n",
      "/under.ts": "if (ready) {\n  api.defaults.baseURL = '/v2';\n}\n",
      "/panel.ts": [
        "export function Panel() {",
        "  useEffect(() => {",
        "    client.defaults.baseURL ||= '/v1';",
        "  }, []);",
        "}",
      ].join("\n"),
      "/read.ts": "export const base = axios.defaults.baseURL;\n",
      "/other.ts": "settings.baseURL = '/v3';\n",
    });

    expect(through).toEqual([
      "api.defaults",
      "axios.defaults",
      "client.defaults",
    ]);
    expect([...store.filesWritingWatched()].sort()).toEqual([
      "/panel.ts",
      "/setup.ts",
      "/under.ts",
    ]);
  });

  it("puts each writing file in the dependencies of the walk that asks", () => {
    const { store } = writesIn({
      "/setup.ts": "axios.defaults.baseURL = process.env.API_URL;\n",
    });
    const sink = createDependencySink();
    withDependencySink(sink, () =>
      store.watchedWritesThrough(["defaults", "baseURL"]),
    );

    expect([...sink.files]).toEqual(["/setup.ts"]);
  });

  it("finds nothing when no pack watches a path", () => {
    const project = projectOf({
      "/setup.ts": "axios.defaults.baseURL = process.env.API_URL;\n",
    });
    const store = new ResolutionStore();
    store.readWatchedWrites(project.getSourceFiles());

    expect(store.watchedWritesThrough(["defaults", "baseURL"])).toEqual([]);
    expect(store.filesWritingWatched().size).toBe(0);
  });

  it("counts a call of a path a setter sets as a write through what it is called on, and only for that path", () => {
    const project = projectOf({
      "/main.ts": "vault.reconfigure({ baseUrl: process.env.VAULT_URL });\n",
      "/plain.ts": "axios.defaults.baseURL('/v1');\n",
    });
    const store = new ResolutionStore([], [], {
      ...NO_RUNTIME_SPELLINGS,
      watchedWrites: [["defaults", "baseURL"], ["reconfigure"]],
      watchedCalls: [["reconfigure"]],
    });
    store.readWatchedWrites(project.getSourceFiles());
    const access = store.factAccess();
    const textOf = (path: string[]): string[] =>
      store
        .watchedWritesThrough(path)
        .map((key) => access.nodeOf(key)?.getText() ?? "");

    expect(textOf(["reconfigure"])).toEqual(["vault.reconfigure"]);
    expect(textOf(["defaults", "baseURL"])).toEqual([]);
  });
});
