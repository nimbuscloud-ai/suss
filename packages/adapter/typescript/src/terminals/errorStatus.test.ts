import { Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { statusFromError } from "./errorStatus.js";

/** What the fixture's handler passes to `res.status(...)`, read against the handler's first parameter. */
function statusFromErrorIn(code: string) {
  const project = createTestProject();
  const file = project.createSourceFile("/app/handler.ts", code);
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText().endsWith(".status"));
  const arg = call?.getArguments()[0];
  const handler = file.getFunctionOrThrow("onError");
  const error = handler.getParameters()[0]?.getNameNode();
  if (arg === undefined || error === undefined || !Node.isIdentifier(error)) {
    throw new Error("fixture must call res.status(...) in onError(err, ...)");
  }
  return statusFromError(arg, error, undefined);
}

describe("statusFromError", () => {
  it("reads a direct field and a fallback chain off the error parameter", () => {
    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status(err.status);
        }
      `),
    ).toEqual({ statusFrom: ["status"] });

    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status(err?.status || err.statusCode ?? 500);
        }
      `),
    ).toEqual({ statusFrom: ["status", "statusCode"], fallbackStatus: 500 });
  });

  it("follows a single-write local variable to the error field chain", () => {
    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          const fallback = 502;
          const code = err.status || fallback;
          res.status(code);
        }
      `),
    ).toEqual({ statusFrom: ["status"], fallbackStatus: 502 });

    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          let code = err.status;
          if (req.headers) {
            code = 500;
          }
          res.status(code);
        }
      `),
    ).toBeNull();
  });

  it("returns null for non-error fields, non-integer fallbacks, and left-hand fallbacks", () => {
    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status(req.status || 500);
        }
      `),
    ).toBeNull();

    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status(err.status || req.fallback);
        }
      `),
    ).toBeNull();

    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status((err.status || 500) || err.statusCode);
        }
      `),
    ).toBeNull();

    expect(
      statusFromErrorIn(`
        function onError(err: any, req: any, res: any, next: any) {
          res.status(err.status + 1);
        }
      `),
    ).toBeNull();
  });

  it("does not read a nested callback's own err as the error the handler was handed", () => {
    expect(
      statusFromErrorIn(`
        declare function load(done: (err: any) => void): void;
        function onError(err: any, req: any, res: any, next: any) {
          load((err) => {
            res.status(err.status || 500);
          });
        }
      `),
    ).toBeNull();
  });
});
