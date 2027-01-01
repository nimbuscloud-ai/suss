/**
 * End-to-end Next.js + OpenAPI contract checks for returned error helpers.
 * Verifies both extracted statuses/conditions and `@suss/checker` confidence
 * (`high` vs `low`) across all five returned-helper patterns.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll } from "@suss/checker";
import { openApiToSummaries } from "@suss/contract-openapi";
import { nextjsFramework } from "@suss/framework-nextjs";

import type { Finding } from "@suss/behavioral-ir";

let root = "";
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-returned-error-helper-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const SWITCH_ERRORS = `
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

const IF_ERRORS = `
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

const CLIENT_TS = `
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

async function runCheck(
  files: Record<string, string>,
  declaredStatuses: number[],
): Promise<Finding[]> {
  const app = fs.mkdtempSync(path.join(root, "app-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(app, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  fs.writeFileSync(
    path.join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
      },
      include: ["**/*.ts"],
    }),
  );

  const codeSummaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(app, "tsconfig.json"),
    frameworks: [nextjsFramework()],
    cacheDir: null,
  }).extractAll();

  const responses: Record<string, { description: string }> = {};
  for (const status of declaredStatuses) {
    responses[String(status)] = { description: `status ${status}` };
  }
  const specSummaries = openApiToSummaries(
    {
      openapi: "3.0.0",
      info: { title: "items", version: "1" },
      paths: {
        "/api/items": {
          get: { responses },
        },
      },
    },
    { source: "openapi:openapi.yaml" },
  );

  return checkAll([...codeSummaries, ...specSummaries]).findings;
}

function summarize(findings: readonly Finding[]) {
  return findings.map((f) => ({
    description: f.description,
    severity: f.severity,
    confidence: f.confidence?.level ?? "high",
    reasons: f.confidence?.reasons ?? [],
  }));
}

describe("returned error helpers against OpenAPI contract", () => {
  it("Program 1: reports 400, 404, 409, 413 and missing 200 all at low confidence, with 0 findings on 500", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/errors.ts": SWITCH_ERRORS,
          "lib/client.ts": CLIENT_TS,
          "app/api/items/route.ts": `
            import { withClient } from "../../../lib/client";
            export const GET = async (request: Request) =>
              withClient({
                request,
                handler: async () => Response.json({ items: [] }, { status: 200 }),
              });
          `,
        },
        [200, 500],
      ),
    );

    const byDesc = new Map(findings.map((f) => [f.description, f]));
    for (const status of [400, 404, 409, 413]) {
      const f = byDesc.get(
        `Handler produces status ${status} which the openapi document does not declare`,
      );
      expect(f).toBeDefined();
      expect(f?.severity).toBe("error");
      expect(f?.confidence).toBe("low");
      expect(f?.reasons.length).toBeGreaterThan(0);
    }

    expect(
      byDesc.has(
        "Handler produces status 500 which the openapi document does not declare",
      ),
    ).toBe(false);

    const missing200 = byDesc.get(
      "The openapi document declares response 200, and the handler has no path that produces it",
    );
    expect(missing200).toBeDefined();
    expect(missing200?.confidence).toBe("low");
  });

  it("Program 2: keeps 404 in report at low confidence when handler throws { type: 'not_found' }", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/errors.ts": SWITCH_ERRORS,
          "lib/client.ts": CLIENT_TS,
          "app/api/items/route.ts": `
            import { withClient } from "../../../lib/client";
            export const GET = async (request: Request) =>
              withClient({
                request,
                handler: async () => {
                  throw { type: "not_found" };
                },
              });
          `,
        },
        [200, 500],
      ),
    );

    const f404 = findings.find((f) => f.description.includes("status 404"));
    expect(f404).toBeDefined();
    expect(f404?.severity).toBe("error");
    expect(f404?.confidence).toBe("low");
  });

  it("Program 3: handleError({ type: 'internal' }) directly in route reports 500 only at high confidence", async () => {
    const route = {
      "lib/errors.ts": SWITCH_ERRORS,
      "app/api/items/route.ts": `
        import { handleError } from "../../../lib/errors";
        export async function GET() {
          return handleError({ type: "internal" });
        }
      `,
    };

    const against200Only = summarize(await runCheck(route, [200]));
    expect(against200Only).toEqual([
      {
        description:
          "Handler produces status 500 which the openapi document does not declare",
        severity: "error",
        confidence: "high",
        reasons: [],
      },
      {
        description:
          "The openapi document declares response 200, and the handler has no path that produces it",
        severity: "warning",
        confidence: "high",
        reasons: [],
      },
    ]);

    const against200And500 = summarize(await runCheck(route, [200, 500]));
    expect(against200And500).toEqual([
      {
        description:
          "The openapi document declares response 200, and the handler has no path that produces it",
        severity: "warning",
        confidence: "high",
        reasons: [],
      },
    ]);
  });

  it("Program 4: if/else helper behaves identically for { type: 'internal' } (high) and unknown err (low)", async () => {
    const directFindings = summarize(
      await runCheck(
        {
          "lib/errors.ts": IF_ERRORS,
          "app/api/items/route.ts": `
            import { handleError } from "../../../lib/errors";
            export async function GET() {
              return handleError({ type: "internal" });
            }
          `,
        },
        [200],
      ),
    );
    expect(directFindings).toEqual([
      {
        description:
          "Handler produces status 500 which the openapi document does not declare",
        severity: "error",
        confidence: "high",
        reasons: [],
      },
      {
        description:
          "The openapi document declares response 200, and the handler has no path that produces it",
        severity: "warning",
        confidence: "high",
        reasons: [],
      },
    ]);

    const unknownFindings = summarize(
      await runCheck(
        {
          "lib/errors.ts": IF_ERRORS,
          "lib/client.ts": CLIENT_TS,
          "app/api/items/route.ts": `
            import { withClient } from "../../../lib/client";
            export const GET = async (request: Request) =>
              withClient({
                request,
                handler: async () => Response.json({ items: [] }, { status: 200 }),
              });
          `,
        },
        [200, 500],
      ),
    );
    for (const status of [400, 404, 409, 413]) {
      const f = unknownFindings.find((one) =>
        one.description.includes(`status ${status}`),
      );
      expect(f?.confidence).toBe("low");
    }
  });

  it("Program 5: handleError(makeErr()) without try/catch reports undeclared statuses at low confidence and missing 200 at high confidence", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/errors.ts": SWITCH_ERRORS,
          "app/api/items/route.ts": `
            import { type ApiError, handleError } from "../../../lib/errors";
            declare function makeErr(): ApiError;
            export async function GET() {
              return handleError(makeErr());
            }
          `,
        },
        [200, 500],
      ),
    );

    const byDesc = new Map(findings.map((f) => [f.description, f]));
    for (const status of [400, 404, 409, 413]) {
      const f = byDesc.get(
        `Handler produces status ${status} which the openapi document does not declare`,
      );
      expect(f).toBeDefined();
      expect(f?.severity).toBe("error");
      expect(f?.confidence).toBe("low");
      expect(f?.reasons.some((r) => r.includes("err.type"))).toBe(true);
    }

    expect(
      byDesc.has(
        "Handler produces status 500 which the openapi document does not declare",
      ),
    ).toBe(false);

    const missing200 = byDesc.get(
      "The openapi document declares response 200, and the handler has no path that produces it",
    );
    expect(missing200).toBeDefined();
    expect(missing200?.confidence).toBe("high");
  });

  it("stays high confidence for route-own statuses under if, 1-status helpers, and request-dependent helper branches", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/responses.ts": `
            export function serviceUnavailableResponse(message: string) {
              return Response.json({ error: message }, { status: 503 });
            }
            export function requireAuthHeader(req: Request) {
              if (!req.headers.get("authorization")) {
                return Response.json({ error: "unauth" }, { status: 401 });
              }
              return Response.json({ ok: true }, { status: 200 });
            }
          `,
          "app/api/items/route.ts": `
            import { requireAuthHeader, serviceUnavailableResponse } from "../../../lib/responses";
            declare function checkHealth(): Promise<{ ok: boolean; err?: string }>;
            export async function GET(req: Request) {
              const health = await checkHealth();
              if (health.err != null) {
                return Response.json({ error: health.err }, { status: 422 });
              }
              if (!health.ok) {
                return serviceUnavailableResponse("down");
              }
              return requireAuthHeader(req);
            }
          `,
        },
        [200],
      ),
    );

    const byStatus = new Map<string, (typeof findings)[number]>();
    for (const f of findings) {
      for (const s of ["422", "503", "401"]) {
        if (f.description.includes(`status ${s}`)) {
          byStatus.set(s, f);
        }
      }
    }
    expect(byStatus.get("422")?.confidence).toBe("high");
    expect(byStatus.get("503")?.confidence).toBe("high");
    expect(byStatus.get("401")?.confidence).toBe("high");
  });

  it("keeps high confidence when helper decides status itself (status-a-helper-decides-itself)", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/auth.ts": `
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
          "app/api/items/route.ts": `
            import { signedIn } from "../../../lib/auth";
            export const GET = async (request: Request) =>
              signedIn(request.headers.get("x-key"));
          `,
        },
        [200, 500],
      ),
    );

    const f401 = findings.find((f) => f.description.includes("status 401"));
    expect(f401).toBeDefined();
    expect(f401?.severity).toBe("error");
    expect(f401?.confidence).toBe("high");
    expect(findings.some((f) => f.description.includes("no path"))).toBe(false);
  });

  it("keeps high confidence for 0-param helper using fetch and catch", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/upstream.ts": `
            export async function fetchFromUpstream(): Promise<Response> {
              try {
                const found = await fetch("https://upstream.example.com");
                if (!found.ok) {
                  return Response.json({ error: "unauth" }, { status: 401 });
                }
                return Response.json({ ok: true }, { status: 200 });
              } catch {
                return Response.json({ error: "bad gateway" }, { status: 502 });
              }
            }
          `,
          "app/api/items/route.ts": `
            import { fetchFromUpstream } from "../../../lib/upstream";
            export async function GET() {
              return fetchFromUpstream();
            }
          `,
        },
        [200],
      ),
    );

    const f401 = findings.find((f) => f.description.includes("status 401"));
    const f502 = findings.find((f) => f.description.includes("status 502"));
    expect(f401?.confidence).toBe("high");
    expect(f502?.confidence).toBe("high");
  });

  it("reports low confidence for destructured const { type } = err, helper predicates, and chained non-request callers", async () => {
    const findings = summarize(
      await runCheck(
        {
          "lib/errors.ts": `
            export type ApiError = { type: "bad_request" | "not_found" | "internal" };
            function isNotFound(e: ApiError): boolean {
              const code = e.type;
              return code === "not_found";
            }
            export function innerError(err: ApiError): Response {
              const { type } = err;
              if (type === "bad_request") {
                return Response.json({ error: "bad" }, { status: 400 });
              }
              if (isNotFound(err)) {
                return Response.json({ error: "missing" }, { status: 404 });
              }
              return Response.json({ error: "internal" }, { status: 500 });
            }
            export function outerError(err: ApiError): Response {
              return innerError(err);
            }
          `,
          "app/api/items/route.ts": `
            import { type ApiError, outerError } from "../../../lib/errors";
            declare function makeErr(): ApiError;
            export async function GET() {
              return outerError(makeErr());
            }
          `,
        },
        [200, 500],
      ),
    );

    const f400 = findings.find((f) => f.description.includes("status 400"));
    const f404 = findings.find((f) => f.description.includes("status 404"));
    expect(f400?.confidence).toBe("low");
    expect(f404?.confidence).toBe("low");
  });

  it("handles the six var446 caller/helper forms with expected confidence", async () => {
    const aTest = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            class Missing extends Error {}
            const isMissing = (e: unknown): boolean => e instanceof Missing;
            export function failed(err: unknown): Response {
              if (isMissing(err)) { return Response.json({}, { status: 404 }); }
              return Response.json({}, { status: 500 });
            }
          `,
          "app/api/items/route.ts": `
            import { failed } from "../../../lib/h";
            export const GET = async () => {
              try { await fetch("https://a.example.com"); } catch (err) { return failed(err); }
              return Response.json({}, { status: 200 });
            };
          `,
        },
        [200, 500],
      ),
    );
    expect(
      aTest.find((f) => f.description.includes("status 404"))?.confidence,
    ).toBe("low");

    const bTakenApart = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            export function failed(err: { type: string }): Response {
              const { type } = err;
              if (type === "gone") { return Response.json({}, { status: 410 }); }
              return Response.json({}, { status: 500 });
            }
          `,
          "app/api/items/route.ts": `
            import { failed } from "../../../lib/h";
            export const GET = async () => {
              try { await fetch("https://a.example.com"); } catch (err) { return failed(err as { type: string }); }
              return Response.json({}, { status: 200 });
            };
          `,
        },
        [200, 500],
      ),
    );
    expect(
      bTakenApart.find((f) => f.description.includes("status 410"))?.confidence,
    ).toBe("low");

    const cTwoCalls = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            export function reply(kind: string): Response {
              if (kind === "missing") { return Response.json({}, { status: 404 }); }
              if (kind === "taken") { return Response.json({}, { status: 409 }); }
              return Response.json({}, { status: 200 });
            }
          `,
          "app/api/items/route.ts": `
            import { reply } from "../../../lib/h";
            export const GET = async (request: Request) => {
              if (!request.headers.get("x")) { return reply("missing"); }
              return reply("ok");
            };
          `,
        },
        [200, 500],
      ),
    );
    expect(
      cTwoCalls.find((f) => f.description.includes("status 404"))?.confidence,
    ).toBe("high");
    expect(
      cTwoCalls.find((f) => f.description.includes("status 409")),
    ).toBeUndefined();

    const dStatusParam = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            export const json = (body: unknown, status = 200): Response => Response.json(body, { status });
          `,
          "app/api/items/route.ts": `
            import { json } from "../../../lib/h";
            export const GET = async (request: Request) => {
              if (!request.headers.get("x")) { return json({}, 418); }
              return json({});
            };
          `,
        },
        [200, 500],
      ),
    );
    expect(
      dStatusParam.find((f) => f.description.includes("status 418"))
        ?.confidence,
    ).toBe("high");

    const eBodyReq = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            export function save(body: { title?: string }): Response {
              if (!body.title) { return Response.json({}, { status: 422 }); }
              return Response.json({}, { status: 200 });
            }
          `,
          "app/api/items/route.ts": `
            import { save } from "../../../lib/h";
            export const GET = async (request: Request) => save(await request.json());
          `,
        },
        [200, 500],
      ),
    );
    expect(
      eBodyReq.find((f) => f.description.includes("status 422"))?.confidence,
    ).toBe("high");

    const fSvcResult = summarize(
      await runCheck(
        {
          "lib/h.ts": `
            export async function load(): Promise<{ ok: boolean; code?: string }> {
              return (await fetch("https://a.example.com")).json() as never;
            }
            export function toResponse(result: { ok: boolean; code?: string }): Response {
              if (result.ok) { return Response.json({}, { status: 200 }); }
              return result.code === "gone" ? Response.json({}, { status: 410 }) : Response.json({}, { status: 500 });
            }
          `,
          "app/api/items/route.ts": `
            import { load, toResponse } from "../../../lib/h";
            export const GET = async () => { const result = await load(); return toResponse(result); };
          `,
        },
        [200, 500],
      ),
    );
    expect(
      fSvcResult.find((f) => f.description.includes("status 410"))?.confidence,
    ).toBe("low");
  });
});
