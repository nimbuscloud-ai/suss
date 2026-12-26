import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { raiseLeaves } from "@suss/extractor";
import { createTestProject } from "@suss/test-project";

import { handlersIn } from "./caughtBy.js";
import { raisedClassOf } from "./exceptionClasses.js";

import type { RawTerminal } from "@suss/extractor";

const LIBRARY = `
export declare class HttpException extends Error {
  constructor(response: unknown, status: number);
}
export declare class NotFoundException extends HttpException {
  constructor(message?: string);
}
`;

const HEAD = `
import { HttpException, NotFoundException } from "@nestjs/common";
import * as common from "@nestjs/common";
import { Missing } from "not-installed";
import { CoreError } from "@nestjs/core";
class Own extends NotFoundException {}
class Plain extends Error {}
declare function read(): Promise<number>;
declare function wrap(error: unknown): unknown;
declare function cleanup(): void;
declare function handle(error: unknown): number;
declare const items: number[];
`;

const TERMINAL: RawTerminal = {
  kind: "throw",
  statusCode: { type: "literal", value: 404 },
  body: null,
  exceptionType: null,
  message: null,
  component: null,
  renderTree: null,
  delegateTarget: null,
  emitEvent: null,
  location: { start: 1, end: 1 },
};

interface Asked {
  /** The class of what `read()` raises. */
  raised?: string;
  /** True when what `read()` raises may be of a class under `raised`. */
  orSubclass?: boolean;
  arrival?: "thrown" | "rejected";
}

/** Whether what `read()` raises gets out of a function with this body. */
function leaves(body: string, asked: Asked = {}): string {
  const project = createTestProject();
  project.createSourceFile("/node_modules/@nestjs/common/index.d.ts", LIBRARY);
  const file = project.createSourceFile(
    "/app/view.ts",
    `${HEAD}
async function view(given: boolean, next: (error: unknown) => void) {
${body}
}
const thrown = new ${asked.raised ?? "NotFoundException"}();
`,
  );
  const view = file.getFunctionOrThrow("view");
  const read = view
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((call) => call.getExpression().getText() === "read");
  const made = file.getVariableDeclarationOrThrow("thrown").getInitializer();
  const exact = made === undefined ? null : raisedClassOf(made);
  if (read === undefined || exact === null) {
    throw new Error("the body has to call read()");
  }
  const raised = asked.orSubclass
    ? { ...exact, mayBeSubclass: "any" as const }
    : exact;
  const caughtBy = handlersIn(view)
    .around(read)
    .map(({ rejected, thrown, ...one }) => {
      const seen = asked.arrival === "rejected" ? rejected : thrown;
      return seen === undefined ? one : { ...one, thrown: seen };
    });
  return raiseLeaves({
    terminal: TERMINAL,
    raised,
    caughtBy: [caughtBy],
  });
}

describe("what gets out of the handlers around a call", () => {
  it.each([
    ["yes", "return await read();"],
    ["yes", "try { await read(); } catch (e) { throw e; }"],
    ["yes", "try { await read(); } catch (e) { throw (e as Error); }"],
    [
      "yes",
      "try { await read(); } catch (e) { if (e instanceof HttpException) { throw e; } return 1; }",
    ],
    [
      "yes",
      "try { await read(); } catch (e) { if (e instanceof common.HttpException) throw e; return 1; }",
    ],
    [
      "yes",
      "try { await read(); } catch (e) { if (!(e instanceof Plain)) throw e; return 1; }",
    ],
    [
      "yes",
      "try { await read(); } catch (e) { if (e instanceof Plain || e instanceof Error) throw e; return 1; }",
    ],
    ["yes", "try { await read(); } catch (e) { return Promise.reject(e); }"],
    ["yes", "try { await read(); } finally { cleanup(); }"],
    [
      "yes",
      "try { await read(); } finally { for (const x of items) { if (x) break; } }",
    ],
    ["yes", "await read().then((x) => x, () => 0);"],
    ["no", "try { await read(); } catch { return 1; }"],
    ["no", 'try { await read(); } catch (e) { throw new Error("x"); }'],
    [
      "no",
      "try { await read(); } catch (e) { if (e instanceof HttpException) return 1; throw e; }",
    ],
    [
      "no",
      "try { await read(); } catch (e) { if (e instanceof Missing) throw e; return 1; }",
    ],
    ["no", "try { await read(); } catch (e) { e = new Error(); throw e; }"],
    ["no", "try { await read(); } finally { return 1; }"],
    [
      "no",
      "for (const x of items) { try { await read(); } finally { break; } }",
    ],
    ["maybe", "try { await read(); } catch (e) { next(e); }"],
    [
      "maybe",
      "try { await read(); } catch (e) { if (given) throw e; return 1; }",
    ],
    ["maybe", "try { await read(); } catch (e) { e = wrap(e); throw e; }"],
    [
      "maybe",
      "try { await read(); } catch (e) { if (given) e = new Error(); throw e; }",
    ],
    ["maybe", "try { await read(); } catch (e) { try { throw e; } catch {} }"],
    ["maybe", "try { await read(); } finally { if (given) return 1; }"],
    [
      "maybe",
      "try { await read(); } finally { switch (given) { default: return 1; case true: cleanup(); } }",
    ],
    [
      "maybe",
      "try { await read(); } catch (e) { switch (given) { default: throw e; case true: return 1; } }",
    ],
    ["maybe", "try { items.forEach(() => read()); } catch { return 1; }"],
    [
      "maybe",
      "try { await read(); } catch (e) { if (e instanceof Unknown) throw e; return 1; }",
    ],
  ])("lets %s out of %s", (expected, body) => {
    expect(leaves(body)).toBe(expected);
  });

  it.each([
    ["maybe", "catch (e) { if (given) continue; throw e; }"],
    ["maybe", "catch (e) { if (given) break; throw e; }"],
    ["maybe", "catch (e) { switch (given) { case true: continue; } throw e; }"],
    [
      "maybe",
      "catch (e) { for (const y of items) { if (y) continue outer; } throw e; }",
    ],
    ["no", "catch (e) { if (e instanceof HttpException) continue; throw e; }"],
    ["yes", "catch (e) { if (e instanceof Plain) continue; throw e; }"],
    ["yes", "catch (e) { switch (given) { case true: break; } throw e; }"],
    ["yes", "catch (e) { for (const y of items) { if (y) break; } throw e; }"],
    [
      "yes",
      "catch (e) { own: for (const y of items) { for (const z of items) { if (z) continue own; } } throw e; }",
    ],
    ["no", "finally { switch (given) { default: continue; } }"],
    ["maybe", "finally { for (const y of items) { continue outer; } }"],
    [
      "yes",
      "finally { own: for (const y of items) { for (const z of items) { if (z) break own; } } }",
    ],
  ])("lets %s out of a try in a loop with %s", (expected, clause) => {
    const body = `outer: for (const x of items) { try { await read(); } ${clause} }`;
    expect(leaves(body)).toBe(expected);
  });

  it.each([
    ["maybe", "continue;"],
    ["maybe", "break;"],
    ["maybe", "if (given) break;"],
    ["yes", ""],
    ["no", "return 1;"],
  ])(
    "lets %s out of a catch in a loop that keeps the error, then runs %j",
    (expected, end) => {
      const loop = `for (const x of items) { try { await read(); } catch (e) { err = e; ${end} } }`;
      expect(
        leaves(`let err: unknown;\n${loop}\nif (err) throw err;\nreturn 1;`),
      ).toBe(expected);
    },
  );

  it.each([
    ["yes", "try { return read(); } catch { return 1; }"],
    ["yes", "try { read(); } catch { return 1; }"],
    ["no", "try { await read(); } catch { return 1; }"],
    ["no", "try { return await read(); } catch { return 1; }"],
    ["no", "try { await (given ? read() : 0); } catch { return 1; }"],
    ["no", "return read().catch(() => 0);"],
    ["no", "return read().catch((e) => { return 0; });"],
    ["no", "return read().then((x) => x, () => 0);"],
    ["no", "await Promise.allSettled([read()]);"],
    ["no", "await Promise.all([read()]).catch(() => 0);"],
    ["yes", "return read().catch((e) => Promise.reject(e));"],
    ["maybe", "return read().catch(handle);"],
    ["maybe", "try { const p = read(); await p; } catch { return 1; }"],
  ])("lets %s of a rejection out of %s", (expected, body) => {
    expect(leaves(body, { arrival: "rejected" })).toBe(expected);
  });

  it.each([
    ["yes", "err = e; throw err;", ""],
    ["yes", "err = e;", "if (err) throw err;"],
    ["yes", "err = err ?? e;", "if (err == null) return 1; throw err;"],
    ["yes", "err = e;", "if (err !== undefined && err !== null) throw err;"],
    ["yes", "err = e;", "if (err !== null) throw err;"],
    ["yes", "err = e;", "if (null === err) return 1; throw err;"],
    ["maybe", "err = e;", "if (err === null || given) return 1; throw err;"],
    ["maybe", "err = e;", "if (given) return 1; if (err) throw err;"],
    ["maybe", "err = e;", "if (err && given) throw err;"],
    ["maybe", "if (given) err = e;", "if (err) throw err;"],
    ["maybe", "err = e;", "if (err) throw err; err = wrap(1);"],
    ["maybe", "e = wrap(e); err = e;", "if (err) throw err;"],
    ["no", "err = e;", "if (err) throw new Error();"],
    ["no", "handle(e);", "if (err) throw err;"],
    ["no", "e = new Error(); err = e;", "if (err) throw err;"],
  ])(
    "lets %s out of a catch that keeps the error with %j, then runs %j",
    (expected, handler, after) => {
      expect(
        leaves(
          `let err: unknown;\ntry { await read(); } catch (e) { ${handler} }\n${after}\nreturn 1;`,
        ),
      ).toBe(expected);
    },
  );

  it("leaves what a callback keeps alone, since the code after it may run first", () => {
    expect(
      leaves(
        "let err: unknown;\nconst p = read().catch((e) => { err = e; });\nif (err) throw err;\nreturn p;",
        { arrival: "rejected" },
      ),
    ).toBe("no");
  });

  it.each([
    ["yes", "Own", "if (e instanceof NotFoundException) throw e;"],
    ["yes", "Plain", "if (e instanceof Error) throw e;"],
    ["no", "Plain", "if (e instanceof HttpException) throw e;"],
    ["no", "Missing", "if (e instanceof HttpException) throw e;"],
    ["maybe", "Missing", "if (e instanceof Error) throw e;"],
    ["maybe", "CoreError", "if (e instanceof HttpException) throw e;"],
    ["yes", "TypeError", "if (e instanceof Error) throw e;"],
  ])(
    "lets %s of a %s out of a catch that runs %s",
    (expected, raised, test) => {
      expect(
        leaves(`try { await read(); } catch (e) { ${test} return 1; }`, {
          raised,
        }),
      ).toBe(expected);
    },
  );

  it.each([
    ["maybe", "if (e instanceof NotFoundException) return 1;"],
    ["yes", "if (e instanceof Plain) return 1;"],
    ["no", "if (e instanceof HttpException) return 1;"],
    ["yes", "if (e instanceof Missing) return 1;"],
    ["maybe", "if (e instanceof CoreError) return 1;"],
  ])(
    "lets %s of an HttpException or a class under it out of a catch that runs %s",
    (expected, test) => {
      expect(
        leaves(`try { await read(); } catch (e) { ${test} throw e; }`, {
          raised: "HttpException",
          orSubclass: true,
        }),
      ).toBe(expected);
    },
  );
});

describe("the name a class goes by", () => {
  it("names a library class by its package, read from its declarations", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/@nestjs/common/index.d.ts",
      LIBRARY,
    );
    const file = project.createSourceFile(
      "/app/view.ts",
      `${HEAD}\nconst a = new Own();\nconst b = new Missing();`,
    );
    const raised = (name: string) =>
      raisedClassOf(
        file.getVariableDeclarationOrThrow(name).getInitializerOrThrow(),
      );
    expect(raised("a")).toEqual({
      exceptionType: "Own",
      exceptionAncestors: [
        "@nestjs/common.NotFoundException",
        "@nestjs/common.HttpException",
        "globalThis.Error",
      ],
    });
    expect(raised("b")).toEqual({
      exceptionType: "not-installed.Missing",
      exceptionAncestors: [],
      ancestryIncomplete: true,
      subclassesFrom: { from: "library", library: "not-installed" },
      unreadFrom: ["not-installed"],
    });
  });

  it("takes the scope of a scoped package as the library its classes come from", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/app/view.ts",
      `${HEAD}\nconst c = new CoreError();`,
    );
    expect(
      raisedClassOf(
        file.getVariableDeclarationOrThrow("c").getInitializerOrThrow(),
      ),
    ).toMatchObject({
      exceptionType: "@nestjs/core.CoreError",
      subclassesFrom: { from: "library", library: "@nestjs" },
      unreadFrom: ["@nestjs"],
    });
  });
});
