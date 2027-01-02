// returnedHelperBranches.test.ts: branches, conditions, settled arguments,
// unread returns, and statusDoubt for returned response helpers.

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { extractRawBranches } from "../assembly.js";
import { ResolutionStore } from "../facts/store.js";
import { isTrueWithArguments } from "./boundConditions.js";
import { bindArguments } from "./helperResolution.js";

import type { RawBranch, TerminalPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";

/** Next.js-style `Response.json(...)` and `new Response(...)`. */
const RESPONSE_PATTERNS: TerminalPattern[] = [
  {
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "Response.json",
    },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
  {
    kind: "response",
    match: { type: "functionCall", functionName: "Response" },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
];

const SWITCH_HANDLE_ERROR = `
  export type ApiError = {
    type: "bad_request" | "not_found" | "conflict" | "too_large" | "internal";
  };

  export function handleError(err: ApiError): Response {
    switch (err.type) {
      case "bad_request":
        return Response.json({ error: "bad" }, { status: 400 });
      case "not_found":
        return Response.json({ error: "missing" }, { status: 404 });
      case "conflict":
        return Response.json({ error: "conflict" }, { status: 409 });
      case "too_large":
        return Response.json({ error: "large" }, { status: 413 });
      default:
        return Response.json({ error: "internal" }, { status: 500 });
    }
  }
`;

const IF_HANDLE_ERROR = `
  export type ApiError = {
    type: "bad_request" | "not_found" | "conflict" | "too_large" | "internal";
  };

  export function handleError(err: ApiError): Response {
    if (err.type === "bad_request") {
      return Response.json({ error: "bad" }, { status: 400 });
    } else if (err.type === "not_found") {
      return Response.json({ error: "missing" }, { status: 404 });
    } else if (err.type === "conflict") {
      return Response.json({ error: "conflict" }, { status: 409 });
    } else if (err.type === "too_large") {
      return Response.json({ error: "large" }, { status: 413 });
    } else {
      return Response.json({ error: "internal" }, { status: 500 });
    }
  }
`;

const CLIENT_HELPER = `
  import { type ApiError, handleError } from "./errors";

  type Handler = (request: Request) => Promise<Response>;

  export async function run(request: Request, handler: Handler) {
    return await handler(request);
  }

  export const withClient = async ({
    request,
    handler,
  }: {
    request: Request;
    handler: Handler;
  }): Promise<Response> => {
    try {
      const response = await run(request, handler);
      return response;
    } catch (err) {
      if (err !== null && typeof err === "object" && "type" in err) {
        return handleError(err as ApiError);
      }
      return handleError({ type: "internal" });
    }
  };
`;

function extractRoute(
  files: Record<string, string>,
  exportName = "GET",
): ReturnType<typeof extractRawBranches> {
  const project = createTestProject();
  for (const [filePath, text] of Object.entries(files)) {
    project.createSourceFile(filePath, text);
  }
  const routeFile = project.getSourceFileOrThrow("/app/api/items/route.ts");
  const fnDecl = routeFile.getFunction(exportName);
  const varDecl = routeFile.getVariableDeclaration(exportName);
  const func = (fnDecl ?? varDecl?.getInitializer()) as
    | FunctionRoot
    | undefined;
  if (func === undefined) {
    throw new Error(`missing export ${exportName}`);
  }
  const store = new ResolutionStore();
  return extractRawBranches(
    func,
    RESPONSE_PATTERNS,
    [],
    [],
    undefined,
    store,
    undefined,
    undefined,
    (callee) => store.resolveCallable(callee),
  );
}

function statusesOf(branches: readonly RawBranch[]): unknown[] {
  return branches.map((b) =>
    b.terminal.statusCode?.type === "literal"
      ? b.terminal.statusCode.value
      : b.terminal.statusCode?.sourceText,
  );
}

describe("boundConditions with object properties and switch arms", () => {
  it("settles switch case arms and if property comparisons against literal object arguments", () => {
    const project = createTestProject();
    const errFile = project.createSourceFile("/errors.ts", SWITCH_HANDLE_ERROR);
    const callerFile = project.createSourceFile(
      "/route.ts",
      `
        import { handleError } from "./errors";
        export function GET() {
          return handleError({ type: "internal" } as const);
        }
      `,
    );
    const helper = errFile.getFunctionOrThrow("handleError");
    const call = callerFile.getFirstDescendantByKindOrThrow(
      SyntaxKind.CallExpression,
    );
    const subs = bindArguments(call.getArguments() as never, helper);
    const cases = helper.getDescendantsOfKind(SyntaxKind.CaseClause);
    expect(cases).toHaveLength(4);
    for (const clause of cases) {
      expect(isTrueWithArguments(clause, subs)).toBe(false);
    }
  });

  it("settles switch case arm to true when literal object matches that case", () => {
    const project = createTestProject();
    const errFile = project.createSourceFile("/errors.ts", SWITCH_HANDLE_ERROR);
    const callerFile = project.createSourceFile(
      "/route.ts",
      `
        import { handleError } from "./errors";
        export function GET() {
          return handleError({ type: "not_found" });
        }
      `,
    );
    const helper = errFile.getFunctionOrThrow("handleError");
    const call = callerFile.getFirstDescendantByKindOrThrow(
      SyntaxKind.CallExpression,
    );
    const subs = bindArguments(call.getArguments() as never, helper);
    const cases = helper.getDescendantsOfKind(SyntaxKind.CaseClause);
    expect(cases.map((c) => isTrueWithArguments(c, subs))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });
});

describe("extractRawBranches for returned error helpers", () => {
  it("Program 1: keeps catch/if/case conditions, unread return, and statusDoubt across chained helpers", () => {
    const result = extractRoute({
      "/lib/errors.ts": SWITCH_HANDLE_ERROR,
      "/lib/client.ts": CLIENT_HELPER,
      "/app/api/items/route.ts": `
        import { withClient } from "../../../lib/client";
        export const GET = async (request: Request) =>
          withClient({
            request,
            handler: async () => Response.json({ items: [] }, { status: 200 }),
          });
      `,
    });

    expect(result.unreadReturns).toBeGreaterThanOrEqual(1);
    const unread = result.branches.filter(
      (b) => b.terminal.unreadSend === true,
    );
    expect(unread.length).toBe(1);

    const byStatus = new Map<number, RawBranch[]>();
    for (const branch of result.branches) {
      if (branch.terminal.statusCode?.type === "literal") {
        const s = branch.terminal.statusCode.value;
        byStatus.set(s, [...(byStatus.get(s) ?? []), branch]);
      }
    }

    for (const status of [400, 404, 409, 413]) {
      const group = byStatus.get(status) ?? [];
      expect(group.length).toBeGreaterThanOrEqual(1);
      for (const b of group) {
        expect(b.conditions.some((c) => c.source === "catchBlock")).toBe(true);
        expect(b.terminal.statusDoubt).toBeDefined();
        expect(b.isDefault).toBe(false);
      }
    }
    const b500s = byStatus.get(500) ?? [];
    for (const b of b500s) {
      expect(b.conditions.some((c) => c.source === "catchBlock")).toBe(true);
      expect(b.isDefault).toBe(false);
    }
    // One 500 comes from handleError(err as ApiError) (unsettled param -> statusDoubt);
    // the catch fallback handleError({ type: "internal" }) uses no parameter and catch alone adds no doubt.
    expect(
      b500s.filter((b) => b.terminal.statusDoubt !== undefined),
    ).toHaveLength(1);
    expect(
      b500s.filter((b) => b.terminal.statusDoubt === undefined),
    ).toHaveLength(1);

    const b400 = byStatus.get(400)?.[0];
    expect(
      b400?.conditions.some((c) => c.sourceText.includes('"bad_request"')),
    ).toBe(true);
    expect(
      b400?.conditions.some((c) => c.sourceText.includes('"type" in err')),
    ).toBe(true);

    // The inner `handleError({ type: "internal" })` fallback should only add 500 (not 400/404/409/413).
    expect(byStatus.get(400)).toHaveLength(1);
    expect(byStatus.get(404)).toHaveLength(1);
    expect(byStatus.get(409)).toHaveLength(1);
    expect(byStatus.get(413)).toHaveLength(1);
    expect(byStatus.get(500)).toHaveLength(2);
  });

  it("Program 3: handleError({ type: 'internal' }) called directly settles to 500 only with no unsettled conditions", () => {
    const result = extractRoute({
      "/lib/errors.ts": SWITCH_HANDLE_ERROR,
      "/app/api/items/route.ts": `
        import { handleError } from "../../../lib/errors";
        export async function GET() {
          return handleError({ type: "internal" });
        }
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([500]);
    expect(result.branches[0]?.conditions).toEqual([]);
    expect(result.branches[0]?.isDefault).toBe(true);
    expect(result.branches[0]?.terminal.statusDoubt).toBeUndefined();
  });

  it("Program 4a: if/else helper called with { type: 'internal' } settles to 500 only with no unsettled conditions", () => {
    const result = extractRoute({
      "/lib/errors.ts": IF_HANDLE_ERROR,
      "/app/api/items/route.ts": `
        import { handleError } from "../../../lib/errors";
        export async function GET() {
          return handleError({ type: "internal" });
        }
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([500]);
    expect(result.branches[0]?.conditions).toEqual([]);
    expect(result.branches[0]?.isDefault).toBe(true);
    expect(result.branches[0]?.terminal.statusDoubt).toBeUndefined();
  });

  it("Program 4b: if/else helper called with unknown error keeps all 5 statuses with conditions and statusDoubt", () => {
    const result = extractRoute({
      "/lib/errors.ts": IF_HANDLE_ERROR,
      "/app/api/items/route.ts": `
        import { type ApiError, handleError } from "../../../lib/errors";
        declare function makeErr(): ApiError;
        export async function GET() {
          return handleError(makeErr());
        }
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([400, 404, 409, 413, 500]);
    for (const branch of result.branches) {
      expect(branch.conditions.length).toBeGreaterThanOrEqual(1);
      expect(branch.terminal.statusDoubt).toBeDefined();
    }
  });

  it("Program 5: switch helper called without try/catch via makeErr() keeps all 5 statuses with statusDoubt and 0 unreadReturns", () => {
    const result = extractRoute({
      "/lib/errors.ts": SWITCH_HANDLE_ERROR,
      "/app/api/items/route.ts": `
        import { type ApiError, handleError } from "../../../lib/errors";
        declare function makeErr(): ApiError;
        export async function GET() {
          return handleError(makeErr());
        }
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([400, 404, 409, 413, 500]);
    for (const branch of result.branches) {
      expect(branch.conditions.length).toBeGreaterThanOrEqual(1);
      expect(branch.terminal.statusDoubt).toBeDefined();
      const status =
        branch.terminal.statusCode?.type === "literal"
          ? branch.terminal.statusCode.value
          : null;
      expect(branch.isDefault).toBe(status === 500);
    }
  });

  it("keeps high confidence (no statusDoubt) when a helper always returns one status under a caller guard", () => {
    const result = extractRoute({
      "/lib/responses.ts": `
        export function serviceUnavailableResponse(message: string) {
          return Response.json({ error: message }, { status: 503 });
        }
      `,
      "/app/api/items/route.ts": `
        import { serviceUnavailableResponse } from "../../../lib/responses";
        declare function checkHealth(): Promise<{ ok: boolean }>;
        export async function GET() {
          const health = await checkHealth();
          if (!health.ok) {
            return serviceUnavailableResponse("down");
          }
          return Response.json({ ok: true }, { status: 200 });
        }
      `,
    });

    expect(statusesOf(result.branches)).toEqual([503, 200]);
    for (const branch of result.branches) {
      expect(branch.terminal.statusDoubt).toBeUndefined();
    }
  });

  it("keeps high confidence (no statusDoubt) when a returned helper tests only the caller's request parameter", () => {
    const result = extractRoute({
      "/lib/auth.ts": `
        export function guardRequest(req: Request) {
          if (req.method !== "POST") {
            return Response.json({ error: "method" }, { status: 405 });
          }
          if (!req.headers.get("authorization")) {
            return Response.json({ error: "unauth" }, { status: 401 });
          }
          return Response.json({ ok: true }, { status: 200 });
        }
      `,
      "/app/api/items/route.ts": `
        import { guardRequest } from "../../../lib/auth";
        export async function GET(req: Request) {
          return guardRequest(req);
        }
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([405, 401, 200]);
    for (const branch of result.branches) {
      expect(branch.terminal.statusDoubt).toBeUndefined();
    }
  });

  it("preserves caller guards above the returned helper call and invocation effects", () => {
    const result = extractRoute({
      "/lib/errors.ts": SWITCH_HANDLE_ERROR,
      "/app/api/items/route.ts": `
        import { handleError } from "../../../lib/errors";
        export async function GET(req: Request) {
          if (!req.headers.get("authorization")) {
            return Response.json({ error: "unauth" }, { status: 401 });
          }
          return handleError({ type: "internal" });
        }
      `,
    });

    expect(statusesOf(result.branches)).toEqual([401, 500]);
    const b500 = result.branches[1];
    expect(b500?.conditions).toHaveLength(1);
    expect(b500?.conditions[0]?.source).toBe("earlyReturn");
    expect(b500?.isDefault).toBe(true);
    expect(b500?.terminal.statusDoubt).toBeUndefined();
    expect(
      b500?.effects.some(
        (e) => e.type === "invocation" && e.callee === "handleError",
      ),
    ).toBe(true);
  });

  it("keeps high confidence (no statusDoubt) when helper decides from its own call (status-a-helper-decides-itself)", () => {
    const result = extractRoute({
      "/lib/auth.ts": `
        export async function findUser(key: string | null): Promise<{ id: string } | null> {
          const found = await fetch(\`https://users.example.com/\${key}\`);
          return found.ok ? ((await found.json()) as { id: string }) : null;
        }
        export async function signedIn(key: string | null): Promise<Response> {
          const user = await findUser(key);
          if (!user) {
            return Response.json({ error: "who" }, { status: 401 });
          }
          return Response.json({ items: [user.id] }, { status: 200 });
        }
      `,
      "/app/api/items/route.ts": `
        import { signedIn } from "../../../lib/auth";
        export const GET = async (request: Request) =>
          signedIn(request.headers.get("x-key"));
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([401, 200]);
    for (const branch of result.branches) {
      expect(branch.terminal.statusDoubt).toBeUndefined();
    }
  });

  it("keeps high confidence for 0-param helper deciding via fetch and catch", () => {
    const result = extractRoute({
      "/lib/upstream.ts": `
        export async function loadUpstream(): Promise<Response> {
          try {
            const found = await fetch("https://upstream.example.com/data");
            if (!found.ok) {
              return Response.json({ error: "unauth" }, { status: 401 });
            }
            return Response.json({ ok: true }, { status: 200 });
          } catch {
            return Response.json({ error: "bad gateway" }, { status: 502 });
          }
        }
      `,
      "/app/api/items/route.ts": `
        import { loadUpstream } from "../../../lib/upstream";
        export const GET = async () => loadUpstream();
      `,
    });

    expect(result.unreadReturns).toBe(0);
    expect(statusesOf(result.branches)).toEqual([401, 200, 502]);
    for (const branch of result.branches) {
      expect(branch.terminal.statusDoubt).toBeUndefined();
    }
  });

  it("attaches statusDoubt for destructured const { type } = err, helper call predicates, and chained non-request outer calls", () => {
    const result = extractRoute({
      "/lib/errors.ts": `
        export type ApiError = { type: "bad_request" | "not_found" | "internal" };
        function isNotFound(e: ApiError): boolean {
          const code = e.type;
          return code === "not_found";
        }
        export function innerHandle(err: ApiError): Response {
          const { type } = err;
          if (type === "bad_request") {
            return Response.json({ error: "bad" }, { status: 400 });
          }
          if (isNotFound(err)) {
            return Response.json({ error: "missing" }, { status: 404 });
          }
          return Response.json({ error: "internal" }, { status: 500 });
        }
        export function outerHandle(err: ApiError): Response {
          return innerHandle(err);
        }
      `,
      "/app/api/items/route.ts": `
        import { type ApiError, outerHandle } from "../../../lib/errors";
        declare function makeErr(): ApiError;
        export const GET = async () => outerHandle(makeErr());
      `,
    });

    expect(statusesOf(result.branches)).toEqual([400, 404, 500]);
    for (const branch of result.branches) {
      expect(branch.terminal.statusDoubt).toBeDefined();
    }
  });

  it("handles element access, in/typeof/nullish/number checks, and spreads in boundConditions", () => {
    const project = createTestProject();
    const errFile = project.createSourceFile(
      "/bound-variants.ts",
      `
        class CustomErr extends Error {}
        export function inspect(err: Record<string, unknown>, extra?: unknown): Response {
          if (err["type"] === "bad" && (extra === undefined || typeof err === "object") && "type" in err && Number(err.code) > 0) {
            return Response.json({}, { status: 400 });
          }
          if (err instanceof CustomErr || extra == null) {
            return Response.json({}, { status: 404 });
          }
          return Response.json({}, { status: 500 });
        }
      `,
    );
    const callerFile = project.createSourceFile(
      "/caller-variants.ts",
      `
        import { inspect } from "./bound-variants";
        declare const base: Record<string, unknown>;
        export function a() {
          return inspect({ type: "bad" }, undefined);
        }
        export function b() {
          return inspect({ ...base, type: "bad" }, "ok");
        }
      `,
    );
    const helper = errFile.getFunctionOrThrow("inspect");
    const calls = callerFile.getDescendantsOfKind(SyntaxKind.CallExpression);
    const [callA, callB] = calls;
    if (callA === undefined || callB === undefined) {
      throw new Error("expected calls");
    }
    const subsA = bindArguments(callA.getArguments() as never, helper);
    const subsB = bindArguments(callB.getArguments() as never, helper);
    const [if0, if1] = helper.getDescendantsOfKind(SyntaxKind.IfStatement);
    if (if0 === undefined || if1 === undefined) {
      throw new Error("expected ifs");
    }
    expect(isTrueWithArguments(if0.getExpression(), subsA)).toBeNull();
    expect(isTrueWithArguments(if1.getExpression(), subsA)).toBe(true);
    expect(isTrueWithArguments(if0.getExpression(), subsB)).toBeNull();
  });

  it("keeps high confidence for await request.json() and lowers confidence for service calls and opaque chained helpers", () => {
    const reqBodyResult = extractRoute({
      "/lib/h.ts": `
        export function save(body: { title?: string }): Response {
          if (!body.title) {
            return Response.json({}, { status: 422 });
          }
          return Response.json({}, { status: 200 });
        }
      `,
      "/app/api/items/route.ts": `
        import { save } from "../../../lib/h";
        export const GET = async (request: Request) => save(await request.json());
      `,
    });
    expect(statusesOf(reqBodyResult.branches)).toEqual([422, 200]);
    for (const b of reqBodyResult.branches) {
      expect(b.terminal.statusDoubt).toBeUndefined();
    }

    const svcResult = extractRoute({
      "/lib/h.ts": `
        export async function load(): Promise<{ ok: boolean; code?: string }> {
          return (await fetch("https://a.example.com")).json() as never;
        }
        export function toResponse(result: { ok: boolean; code?: string }): Response {
          if (result.ok) {
            return Response.json({}, { status: 200 });
          }
          return result.code === "gone"
            ? Response.json({}, { status: 410 })
            : Response.json({}, { status: 500 });
        }
      `,
      "/app/api/items/route.ts": `
        import { load, toResponse } from "../../../lib/h";
        export const GET = async () => {
          const result = await load();
          return toResponse(result);
        };
      `,
    });
    expect(statusesOf(svcResult.branches)).toEqual([200, 410, 500]);
    for (const b of svcResult.branches) {
      expect(b.terminal.statusDoubt).toBeDefined();
    }

    const chainedOpaque = extractRoute({
      "/lib/chain.ts": `
        export function inner(x: { n: number }) {
          if (Number.isFinite(x.n) ? x.n > 1 : false) {
            return Response.json({}, { status: 400 });
          }
          return Response.json({}, { status: 200 });
        }
        export function outer(y: { n: number }) {
          return inner(y);
        }
        export function cycle(z: number): Response {
          if (z > 0) return cycle(z - 1);
          return Response.json({}, { status: 200 });
        }
      `,
      "/app/api/items/route.ts": `
        import { outer, cycle } from "../../../lib/chain";
        declare function getN(): { n: number };
        export const GET = async (req: Request) => {
          if (req.method === "HEAD") return cycle(1);
          return outer(getN());
        };
      `,
    });
    const b400 = chainedOpaque.branches.find(
      (b) =>
        b.terminal.statusCode?.type === "literal" &&
        b.terminal.statusCode.value === 400,
    );
    expect(b400?.terminal.statusDoubt).toBeDefined();
  });

  it("evaluates comparisons, loose equality, missing properties, computed keys, and type checks in boundConditions", () => {
    const project = createTestProject();
    const errFile = project.createSourceFile(
      "/bound-full.ts",
      `
        export function checkAll(
          n: number,
          obj: Record<string, unknown>,
          fn: () => void,
        ): Response {
          if (n >= 10 && n <= 20 && n > 5 && n < 30 && n == 15 && n != 9 && n === 15 && n !== 9) {
            return Response.json({}, { status: 400 });
          }
          if (obj.missing === undefined || obj == null || null == obj || obj != null || typeof fn === "function") {
            return Response.json({}, { status: 404 });
          }
          if ("a" in obj && (123 in obj || "a" in "not-obj")) {
            return Response.json({}, { status: 409 });
          }
          if (n === 1 || n === 2 || obj.missing == "x") {
            return Response.json({}, { status: 422 });
          }
          return Response.json({}, { status: 500 });
        }
      `,
    );
    const callerFile = project.createSourceFile(
      "/caller-full.ts",
      `
        import { checkAll } from "./bound-full";
        declare const k: string;
        export function callA() {
          return checkAll(15, { present: 1 }, () => {});
        }
        export function callB() {
          return checkAll(5, { [k]: 1 }, () => {});
        }
      `,
    );
    const helper = errFile.getFunctionOrThrow("checkAll");
    const calls = callerFile.getDescendantsOfKind(SyntaxKind.CallExpression);
    const [callA, callB] = calls;
    if (!callA || !callB) {
      throw new Error("missing calls");
    }
    const subsA = bindArguments(callA.getArguments() as never, helper);
    const subsB = bindArguments(callB.getArguments() as never, helper);
    const ifs = helper.getDescendantsOfKind(SyntaxKind.IfStatement);
    expect(isTrueWithArguments(ifs[0]?.getExpression() as never, subsA)).toBe(
      true,
    );
    expect(isTrueWithArguments(ifs[0]?.getExpression() as never, subsB)).toBe(
      false,
    );
    expect(isTrueWithArguments(ifs[1]?.getExpression() as never, subsA)).toBe(
      true,
    );
    expect(isTrueWithArguments(ifs[2]?.getExpression() as never, subsA)).toBe(
      false,
    );
    expect(isTrueWithArguments(ifs[3]?.getExpression() as never, subsA)).toBe(
      false,
    );
  });

  it("handles destructured fallbacks, rest parameters, mutual recursion cycles, method-call conditions, and store-less reads", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/lib/complex.ts",
      `
        export function leaf(
          { type, nested: { a } }: { type: string; nested: { a?: number } },
          ..._rest: unknown[]
        ) {
          if (!type.startsWith("bad") && !(Number.isNaN(a) ? true : false)) {
            return Response.json({}, { status: 400 });
          }
          return Response.json({}, { status: 500 });
        }
        export function wrapA(n: number, opts: { type: string; nested: { a?: number } }): Response {
          if (n > 0) return wrapB(n - 1, opts);
          return leaf(opts);
        }
        export function wrapB(n: number, opts: { type: string; nested: { a?: number } }): Response {
          if (n > 10) return wrapA(n - 1, opts);
          return leaf(opts, "extra");
        }
      `,
    );
    const routeFile = project.createSourceFile(
      "/app/api/items/route.ts",
      `
        import { wrapA, wrapB } from "../../../lib/complex";
        declare function loadOpts(): { type: string; nested: { a?: number } };
        export const GET = async () => wrapA(1, loadOpts());
        export const POST = async () => wrapB(1, loadOpts());
      `,
    );

    const store = new ResolutionStore();
    const getFn = routeFile
      .getVariableDeclarationOrThrow("GET")
      .getInitializerOrThrow() as FunctionRoot;
    const postFn = routeFile
      .getVariableDeclarationOrThrow("POST")
      .getInitializerOrThrow() as FunctionRoot;

    const localRoute = project.createSourceFile(
      "/app/api/local/route.ts",
      `
        function localLeaf(n: number) {
          if (n > 0) return Response.json({}, { status: 400 });
          return Response.json({}, { status: 200 });
        }
        declare function pickN(): number;
        export const GET = async () => localLeaf(pickN());
      `,
    );
    const localGet = localRoute
      .getVariableDeclarationOrThrow("GET")
      .getInitializerOrThrow() as FunctionRoot;

    // Extract without a ResolutionStore (exercises returnedReads fallback cache).
    const noStore = extractRawBranches(
      localGet,
      RESPONSE_PATTERNS,
      [],
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(statusesOf(noStore.branches)).toEqual([400, 200]);

    // Extract both GET and POST with store (exercises cycle detection + sharedByUnits).
    const getRes = extractRawBranches(
      getFn,
      RESPONSE_PATTERNS,
      [],
      [],
      undefined,
      store,
      undefined,
      undefined,
      (callee) => store.resolveCallable(callee),
    );
    const postRes = extractRawBranches(
      postFn,
      RESPONSE_PATTERNS,
      [],
      [],
      undefined,
      store,
      undefined,
      undefined,
      (callee) => store.resolveCallable(callee),
    );
    expect(statusesOf(getRes.branches)).toContain(400);
    expect(statusesOf(postRes.branches)).toContain(500);
  });
});
