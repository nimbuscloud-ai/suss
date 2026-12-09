import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { statusFromError } from "./errorStatus.js";

function statusArgIn(code: string) {
  const project = createTestProject();
  const file = project.createSourceFile("/app/handler.ts", code);
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText().endsWith(".status"));
  const arg = call?.getArguments()[0];
  if (arg === undefined) {
    throw new Error("fixture must call res.status(...)");
  }
  return arg;
}

describe("statusFromError", () => {
  it("reads a direct field and a fallback chain off the error parameter", () => {
    const direct = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status(err.status);
      }
    `);
    expect(statusFromError(direct, "err", undefined)).toEqual({
      statusFrom: ["status"],
    });

    const chain = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status(err?.status || err.statusCode ?? 500);
      }
    `);
    expect(statusFromError(chain, "err", undefined)).toEqual({
      statusFrom: ["status", "statusCode"],
      fallbackStatus: 500,
    });
  });

  it("follows a single-write local variable to the error field chain", () => {
    const viaConst = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        const fallback = 502;
        const code = err.status || fallback;
        res.status(code);
      }
    `);
    expect(statusFromError(viaConst, "err", undefined)).toEqual({
      statusFrom: ["status"],
      fallbackStatus: 502,
    });

    const reassigned = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        let code = err.status;
        if (req.headers) {
          code = 500;
        }
        res.status(code);
      }
    `);
    expect(statusFromError(reassigned, "err", undefined)).toBeNull();
  });

  it("returns null for non-error fields, non-integer fallbacks, and left-hand fallbacks", () => {
    const otherName = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status(req.status || 500);
      }
    `);
    expect(statusFromError(otherName, "err", undefined)).toBeNull();

    const nonNumberFallback = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status(err.status || req.fallback);
      }
    `);
    expect(statusFromError(nonNumberFallback, "err", undefined)).toBeNull();

    const fallbackOnLeft = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status((err.status || 500) || err.statusCode);
      }
    `);
    expect(statusFromError(fallbackOnLeft, "err", undefined)).toBeNull();

    const nonOrBinary = statusArgIn(`
      function onError(err: any, req: any, res: any, next: any) {
        res.status(err.status + 1);
      }
    `);
    expect(statusFromError(nonOrBinary, "err", undefined)).toBeNull();
  });
});
