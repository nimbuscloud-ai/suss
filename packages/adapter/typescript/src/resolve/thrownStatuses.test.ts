import { SyntaxKind } from "ts-morph";
import { describe, expect, it, vi } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import {
  positionsRead,
  statusFieldsOf,
  statusFieldsRead,
} from "./thrownStatuses.js";
import { thrownValueOf } from "./thrownValue.js";

function thrownExpressionIn(code: string, path = "/app/errors.ts") {
  const project = createTestProject();
  const file = project.createSourceFile(path, code);
  const statement = file.getDescendantsOfKind(SyntaxKind.ThrowStatement)[0];
  if (statement === undefined) {
    throw new Error("fixture must contain a throw statement");
  }
  return statement.getExpression();
}

describe("statusFieldsOf and thrownValueOf", () => {
  it("reads status fields off an object literal, including shorthand and computed values", () => {
    const expr = thrownExpressionIn(`
      function f() {
        const statusCode = 409;
        throw { status: 404, statusCode, message: "missing", invalid: 99 };
      }
    `);
    expect(statusFieldsOf(expr, undefined)).toEqual({
      status: 404,
      statusCode: 409,
    });
  });

  it("clears earlier fields on an unread spread and keeps fields written after it", () => {
    const cleared = thrownExpressionIn(`
      declare const extra: Record<string, unknown>;
      function f() {
        throw { status: 404, ...extra };
      }
    `);
    expect(statusFieldsOf(cleared, undefined)).toBeUndefined();

    const overridden = thrownExpressionIn(`
      declare const extra: Record<string, unknown>;
      function f() {
        throw { ...extra, status: 410 };
      }
    `);
    expect(statusFieldsOf(overridden, undefined)).toEqual({ status: 410 });
  });

  it("reads status fields off Object.assign over a new Error or class instance", () => {
    const assigned = thrownExpressionIn(`
      function f() {
        throw Object.assign(new Error("gone"), { status: 410 });
      }
    `);
    expect(statusFieldsOf(assigned, undefined)).toEqual({ status: 410 });

    const overwrittenByUnknown = thrownExpressionIn(`
      declare const extra: object;
      function f() {
        throw Object.assign(new Error("gone"), { status: 410 }, extra);
      }
    `);
    expect(statusFieldsOf(overwrittenByUnknown, undefined)).toBeUndefined();

    const emptyAssign = thrownExpressionIn(`
      function f() {
        throw Object.assign();
      }
    `);
    expect(thrownValueOf(emptyAssign)).toBeNull();
  });

  it("reads class field initializers, parameter properties, constructor writes, defaults and super() chains", () => {
    const fromHierarchy = thrownExpressionIn(`
      class HttpError extends Error {
        static status = 500;
        statusCode = 502;
        constructor(public status: number = 500, ...rest: unknown[]) {
          super();
        }
      }
      class NotFound extends HttpError {
        constructor() {
          super(404);
        }
      }
      function f() {
        throw new NotFound();
      }
    `);
    expect(statusFieldsOf(fromHierarchy, undefined)).toEqual({
      status: 404,
      statusCode: 502,
    });

    const fromDefaultAndThis = thrownExpressionIn(`
      class BaseError extends Error {
        status: number;
        constructor(code = 422) {
          super();
          this.status = code;
        }
      }
      class SubError extends BaseError {}
      function f() {
        throw new SubError();
      }
    `);
    expect(statusFieldsOf(fromDefaultAndThis, undefined)).toEqual({
      status: 422,
    });

    const conditionalWrite = thrownExpressionIn(`
      class MaybeError extends Error {
        status = 400;
        constructor(flag: boolean) {
          super();
          if (flag) {
            this.status = 409;
          }
        }
      }
      function f(flag: boolean) {
        throw new MaybeError(flag);
      }
    `);
    expect(statusFieldsOf(conditionalWrite, undefined)).toBeUndefined();
  });

  it("follows a single-write local variable and drops fields when the variable is mutated", () => {
    const kept = thrownExpressionIn(`
      class Gone extends Error {
        status = 410;
      }
      function f() {
        const err = new Gone();
        throw err;
      }
    `);
    expect(statusFieldsOf(kept, undefined)).toEqual({ status: 410 });

    const mutated = thrownExpressionIn(`
      class Gone extends Error {
        status = 410;
      }
      function f() {
        const err = new Gone();
        err.status = 500;
        throw err;
      }
    `);
    expect(thrownValueOf(mutated)?.fieldsKept).toBe(false);
    expect(statusFieldsOf(mutated, undefined)).toBeUndefined();

    const reassigned = thrownExpressionIn(`
      class Gone extends Error { status = 410; }
      function f(flag: boolean) {
        let err = new Gone();
        if (flag) {
          err = new Error("other");
        }
        throw err;
      }
    `);
    expect(thrownValueOf(reassigned)).toBeNull();
  });

  it("reads a status the code writes on a local error before throwing it", () => {
    const written = thrownExpressionIn(`
      function f() {
        const error = new Error("gone");
        error.status = 410;
        throw error;
      }
    `);
    expect(statusFieldsOf(written, undefined)).toEqual({ status: 410 });

    const underCondition = thrownExpressionIn(`
      function f(flag: boolean) {
        const error = new Error("gone");
        if (flag) {
          error.status = 409;
        }
        throw error;
      }
    `);
    expect(statusFieldsOf(underCondition, undefined)).toBeUndefined();
  });

  it("reads a status a JavaScript class's constructor writes without declaring the field", () => {
    const undeclared = thrownExpressionIn(
      `
      class NotFound extends Error {
        constructor() {
          super("missing");
          this.status = 404;
        }
      }
      function f() {
        throw new NotFound();
      }
    `,
      "/app/errors.js",
    );
    expect(statusFieldsOf(undeclared, undefined)).toEqual({ status: 404 });
  });

  it("reads a status a subclass's constructor writes on a field its base declares", () => {
    const overridden = thrownExpressionIn(`
      class HttpError extends Error {
        status = 500;
      }
      class NotFound extends HttpError {
        constructor() {
          super();
          this.status = 404;
        }
      }
      function f() {
        throw new NotFound();
      }
    `);
    expect(statusFieldsOf(overridden, undefined)).toEqual({ status: 404 });
  });

  it("reads the status without evaluating a message the constructors only pass on to Error", () => {
    const expr = thrownExpressionIn(`
      declare function describe(id: string): string;
      class AppError extends Error {
        status: number;
        constructor(message: string, status: number, { hint }: { hint?: string } = {}) {
          super(message);
          this.status = status;
        }
      }
      class NotFound extends AppError {
        constructor(message: string, options: { hint?: string }) {
          super(message, 404, options);
        }
      }
      function f(id: string) {
        throw new NotFound(describe(id), { hint: describe("hint") });
      }
    `);
    expect(statusFieldsOf(expr, undefined)).toEqual({ status: 404 });

    const file = expr.getSourceFile();
    expect([...positionsRead(file.getClassOrThrow("NotFound"))]).toEqual([]);
    expect([...positionsRead(file.getClassOrThrow("AppError"))]).toEqual([1]);
  });

  it("evaluates an argument a constructor reads outside its super call, or stores as a parameter property", () => {
    const expr = thrownExpressionIn(`
      class AppError extends Error {
        constructor(message: string, public status: number, detail: string) {
          super(message);
          this.detail = detail;
        }
      }
      class Logged extends AppError {
        constructor(message: string) {
          super(message, 500, message);
        }
      }
      function f() {
        throw new Logged("boom");
      }
    `);
    const file = expr.getSourceFile();
    expect([...positionsRead(file.getClassOrThrow("AppError"))]).toEqual([
      1, 2,
    ]);
    expect([...positionsRead(file.getClassOrThrow("Logged"))]).toEqual([0]);
  });

  it("follows an argument to the base parameter that reads it, through a reordered super call or no constructor", () => {
    const reordered = thrownExpressionIn(`
      class HttpError extends Error {
        constructor(message: string, public status: number) { super(message); }
      }
      class Rejected extends HttpError {
        constructor(status: number, message: string) { super(message, status); }
      }
      function f() {
        throw new Rejected(409, "taken");
      }
    `);
    expect(statusFieldsOf(reordered, undefined)).toEqual({ status: 409 });

    const passedThrough = thrownExpressionIn(`
      class HttpError extends Error {
        constructor(message: string, public status: number) { super(message); }
      }
      class Rejected extends HttpError {}
      function f() {
        throw new Rejected("taken", 422);
      }
    `);
    expect(statusFieldsOf(passedThrough, undefined)).toEqual({ status: 422 });
  });

  it("joins what a base sets through super calls under a condition", () => {
    const base = `
      class HttpError extends Error {
        status: number;
        constructor(message: string, status = 500) {
          super(message);
          this.status = status;
        }
      }
    `;
    const agreeing = thrownExpressionIn(`
      ${base}
      class Conflict extends HttpError {
        constructor(message?: string) {
          if (message === undefined) {
            super("Conflict", 409);
          } else {
            super(message, 409);
          }
        }
      }
      function f() {
        throw new Conflict();
      }
    `);
    expect(statusFieldsRead(agreeing, undefined)).toEqual({
      fields: { status: 409 },
      unread: [],
    });

    const differing = thrownExpressionIn(`
      ${base}
      class Rejected extends HttpError {
        constructor(gone: boolean) {
          if (gone) {
            super("Gone", 410);
          } else {
            super("Conflict", 409);
          }
        }
      }
      function f(gone: boolean) {
        throw new Rejected(gone);
      }
    `);
    expect(statusFieldsRead(differing, undefined)).toEqual({
      fields: undefined,
      unread: ["status"],
    });
  });

  it("ignores spread constructor args, unknown bases, and library classes", () => {
    const spreadArgs = thrownExpressionIn(`
      class HttpError extends Error {
        constructor(public status: number) { super(); }
      }
      class Sub extends HttpError {
        constructor(...args: [number]) {
          super(...args);
        }
      }
      declare const args: [number];
      function f() {
        throw new Sub(...args);
      }
    `);
    expect(statusFieldsOf(spreadArgs, undefined)).toBeUndefined();

    const libError = thrownExpressionIn(`
      function f() {
        throw new Error("boom");
      }
    `);
    expect(statusFieldsOf(libError, undefined)).toBeUndefined();
  });
});

describe("statusFieldsOf with the resolution store", () => {
  it("settles a status field from an enum member argument without asking the store what was written to it", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app/codes.ts",
      'export enum Status { Gone = 410 }\nexport enum Code { Gone = "GONE" }',
    );
    const file = project.createSourceFile(
      "/app/errors.ts",
      `
      import { Code, Status } from "./codes";
      class HttpError extends Error {
        constructor(public status: number, public code: Code) { super(); }
      }
      function f() {
        throw new HttpError(Status.Gone, Code.Gone);
      }
    `,
    );
    const thrown = file
      .getFirstDescendantByKindOrThrow(SyntaxKind.ThrowStatement)
      .getExpression();
    const store = new ResolutionStore();
    const asked = vi.spyOn(store, "resolveEvaluatedValue");

    expect(statusFieldsRead(thrown, store)).toEqual({
      fields: { status: 410 },
      unread: ["code"],
    });
    const enumReads = asked.mock.calls
      .map(([node]) => node.getText())
      .filter((text) => /^(Status|Code)(\.Gone)?$/.test(text));
    expect(enumReads).toEqual([]);
  });

  it("settles a status field from an enum member argument without running the statements before the throw", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app/codes.ts",
      "export enum Status { Gone = 410 }",
    );
    const file = project.createSourceFile(
      "/app/errors.ts",
      `
      import { Status } from "./codes";
      class HttpError extends Error {
        constructor(public status: number) { super(); }
      }
      function lookup(where: { id: string }) {
        return where.id.length > 0 ? where.id : undefined;
      }
      function f(id: string) {
        const found = lookup({ id });
        if (found === undefined) {
          throw new HttpError(Status.Gone);
        }
      }
    `,
    );
    const thrown = file
      .getFirstDescendantByKindOrThrow(SyntaxKind.ThrowStatement)
      .getExpression();
    const store = new ResolutionStore();
    const resolved = vi.spyOn(store, "resolveCallable");

    expect(statusFieldsRead(thrown, store)).toEqual({
      fields: { status: 410 },
      unread: [],
    });
    const earlierCalls = resolved.mock.calls
      .map(([node]) => node.getText())
      .filter((text) => text === "lookup");
    expect(earlierCalls).toEqual([]);
  });

  const optionsErrorAfterLookup = (options: string): string => `
    class HttpError extends Error {
      statusCode: number;
      constructor(opts: { statusCode: number; message?: string }) {
        super(opts.message);
        this.statusCode = opts.statusCode;
      }
    }
    function lookup(where: { id: string }) {
      return where.id.length > 0 ? where.id : undefined;
    }
    function f(id: string) {
      const code = 404;
      const found = lookup({ id });
      if (found === undefined) {
        throw new HttpError(${options});
      }
    }
  `;

  const lookupsResolvedFor = (code: string) => {
    const thrown = thrownExpressionIn(code);
    const store = new ResolutionStore();
    const resolved = vi.spyOn(store, "resolveCallable");
    const read = statusFieldsRead(thrown, store);
    const lookups = resolved.mock.calls
      .map(([node]) => node.getText())
      .filter((text) => text === "lookup");
    return { read, lookups };
  };

  it("settles a status field from an object of literals without running the statements before the throw", () => {
    const { read, lookups } = lookupsResolvedFor(
      optionsErrorAfterLookup("{ statusCode: 404 }"),
    );

    expect(read).toEqual({ fields: { statusCode: 404 }, unread: [] });
    expect(lookups).toEqual([]);
  });

  it("runs the statements before the throw for an object that reads a name", () => {
    const { read, lookups } = lookupsResolvedFor(
      optionsErrorAfterLookup("{ statusCode: code }"),
    );

    expect(read).toEqual({ fields: { statusCode: 404 }, unread: [] });
    expect(lookups.length).toBeGreaterThan(0);
  });

  it("settles a base's status through a super call under a condition, without evaluating what the base passes on to Error", () => {
    const thrown = thrownExpressionIn(`
      class Conflict extends Error {
        status: number;
        constructor(message: string, public detail?: string) {
          super(message);
          this.status = 409;
        }
      }
      class Taken extends Conflict {
        constructor(name: string, detail?: string) {
          if (detail === undefined) {
            super(name);
          } else {
            super(name, detail);
          }
        }
      }
      function f(name: string) {
        throw new Taken(name, "in use");
      }
    `);
    const store = new ResolutionStore();
    const asked = vi.spyOn(store, "resolveEvaluatedValue");

    expect(statusFieldsRead(thrown, store)).toEqual({
      fields: { status: 409 },
      unread: ["detail"],
    });
    const file = thrown.getSourceFile();
    expect([...positionsRead(file.getClassOrThrow("Taken"))]).toEqual([1]);
    const nameReads = asked.mock.calls
      .map(([node]) => node.getText())
      .filter((text) => text === "name");
    expect(nameReads).toEqual([]);
  });

  it("never evaluates an argument a subclass passes up to a base that only writes fields under a condition", () => {
    const thrown = thrownExpressionIn(`
      class BaseError extends Error {
        extensions: Record<string, unknown>;
        constructor(message: string, code?: string, extensions?: Record<string, unknown>) {
          if (extensions === undefined) {
            super(message);
            this.extensions = { code };
          } else {
            super(message);
            this.extensions = { ...extensions, code };
          }
        }
      }
      class InputError extends BaseError {
        constructor(message: string, extensions?: Record<string, unknown>) {
          super(message, "BAD_INPUT", extensions);
        }
      }
      function fail(reason: string) {
        throw new InputError(reason);
      }
    `);
    const store = new ResolutionStore();
    const asked = vi.spyOn(store, "resolveEvaluatedValue");

    expect(statusFieldsRead(thrown, store)).toEqual({
      fields: undefined,
      unread: ["extensions"],
    });
    const file = thrown.getSourceFile();
    expect([...positionsRead(file.getClassOrThrow("BaseError"))]).toEqual([]);
    expect([...positionsRead(file.getClassOrThrow("InputError"))]).toEqual([]);
    const passedUp = asked.mock.calls
      .map(([node]) => node.getText())
      .filter((text) => text === "reason" || text === "extensions");
    expect(passedUp).toEqual([]);
  });
});

describe("statusFieldsRead", () => {
  it("says which field a project class may set to a status the run didn't read", () => {
    const expr = thrownExpressionIn(`
      class HttpError extends Error {
        constructor(public status: number) { super(); }
      }
      function fail(code: number) {
        throw new HttpError(code);
      }
    `);
    expect(statusFieldsRead(expr, undefined)).toEqual({
      fields: undefined,
      unread: ["status"],
    });
  });

  it("says any field may be unread for a value it can't follow, and none for a built-in error", () => {
    const passed = thrownExpressionIn(`
      function rethrow(err: unknown) {
        throw err;
      }
    `);
    expect(statusFieldsRead(passed, undefined).unread).toEqual(["*"]);

    const builtIn = thrownExpressionIn(`
      function f() {
        throw new TypeError("bad");
      }
    `);
    expect(statusFieldsRead(builtIn, undefined)).toEqual({
      fields: undefined,
      unread: [],
    });
  });
});
