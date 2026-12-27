import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { servingMethods } from "@suss/behavioral-ir";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { nextjsFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const fixturesDir = path.resolve(__dirname, "../../../../fixtures/nextjs");

async function runAdapter(): Promise<BehavioralSummary[]> {
  const project = createFixtureProject(fixturesDir, "**/*.ts");

  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [nextjsFramework()],
  });

  return await adapter.extractAll();
}

function isRoute(summary: BehavioralSummary): boolean {
  return summary.identity.boundaryBinding?.semantics.name === "rest";
}

function routeOf(summary: BehavioralSummary): string {
  const binding = summary.identity.boundaryBinding;
  if (binding === null || binding.semantics.name !== "rest") {
    return "<not a route>";
  }
  return `${binding.semantics.method} ${binding.semantics.path}`;
}

function statusesOf(summary: BehavioralSummary): number[] {
  const codes: number[] = [];
  for (const t of summary.transitions) {
    if (
      t.output.type === "response" &&
      t.output.statusCode?.type === "literal"
    ) {
      codes.push(t.output.statusCode.value as number);
    }
  }
  return codes.sort((a, b) => a - b);
}

/** The status each transition of each route's handler sends, in transition order. */
function statusCodesByRoute(
  summaries: readonly BehavioralSummary[],
): Record<string, unknown[]> {
  return Object.fromEntries(
    summaries
      .filter(isRoute)
      .map((one) => [
        routeOf(one),
        one.transitions.map((t) =>
          t.output.type === "response" ? t.output.statusCode : null,
        ),
      ]),
  );
}

function literal(value: number): { type: "literal"; value: number } {
  return { type: "literal", value };
}

async function extract(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(files)) {
    project.createSourceFile(file, text);
  }
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [nextjsFramework()],
  });
  return await adapter.extractAll();
}

describe("nextjsFramework: pack shape", () => {
  it("finds routes and what runs in front of them by where their files are, and server actions by their directive", () => {
    const pack = nextjsFramework();
    expect(pack.name).toBe("nextjs");
    expect(pack.discovery.map((d) => [d.kind, d.match.type])).toEqual([
      ["handler", "fileConvention"],
      ["handler", "fileConvention"],
      ["middleware", "fileConvention"],
      ["middleware", "fileConvention"],
      ["action", "marked"],
    ]);
    expect(
      pack.declarations?.declarations.map((declared) => declared.name),
    ).toEqual(["marked"]);
  });
});

describe("nextjsFramework: extraction", () => {
  let summaries: BehavioralSummary[];

  beforeAll(async () => {
    summaries = await runAdapter();
  }, 90_000);

  it("reads one handler per method a route file exports", () => {
    expect(
      summaries
        .filter((one) => one.kind === "handler")
        .map(routeOf)
        .sort(),
    ).toEqual([
      "* /api/legacy",
      "DELETE /api/orders/{id}",
      "GET /api/orders",
      "GET /api/orders/{id}",
      "POST /api/orders",
    ]);
  });

  it("makes the functions a use server module exports actions, each bound by its module and name", () => {
    const bound = summaries
      .filter((one) => one.kind === "action")
      .map((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        return semantics?.name === "function-call"
          ? `${semantics.module} ${semantics.exportName} ${one.identity.name}`
          : `${one.identity.name} <unbound>`;
      })
      .sort();
    expect(bound).toEqual([
      "app/actions.ts archiveOrder archiveOrder",
      "app/actions.ts cancelOrder cancelOrder",
      "app/actions.ts createOrder createOrder",
      "app/actions.ts default default",
      "app/actions.ts quote quote",
      "app/actions.ts refundOrder refundOrder",
      "app/actions.ts updateOrder updateOrder",
      "app/cache.ts default default",
      "app/cache.ts getOrderHistory getOrderHistory",
      "app/cache.ts revalidateOrders revalidateOrders",
    ]);
  });

  it("reads a response the handler constructs", () => {
    const post = summaries.find(
      (s) => routeOf(s) === "POST /api/orders",
    ) as BehavioralSummary;
    expect(statusesOf(post)).toEqual([201, 400]);
  });

  it("reads the statuses a handler answers with", () => {
    const get = summaries.find(
      (s) => routeOf(s) === "GET /api/orders/{id}",
    ) as BehavioralSummary;
    expect(statusesOf(get)).toEqual([200, 404]);
  });

  it("takes the status off the init object", () => {
    const del = summaries.find(
      (s) => routeOf(s) === "DELETE /api/orders/{id}",
    ) as BehavioralSummary;
    expect(statusesOf(del)).toEqual([202, 404]);
  });

  it("reads the body a handler sends", () => {
    const list = summaries.find(
      (s) => routeOf(s) === "GET /api/orders",
    ) as BehavioralSummary;
    const ok = list.transitions[0];
    expect(ok.output.type).toBe("response");
    if (ok.output.type === "response") {
      expect(JSON.stringify(ok.output.body)).toContain("orders");
    }
  });

  it("reads a pages handler through the response it was handed", () => {
    const legacy = summaries.find(
      (s) => routeOf(s) === "* /api/legacy",
    ) as BehavioralSummary;
    // The path is right and the statuses are right. There is no method,
    // because one export serves all of them, so this route does not pair with
    // a caller.
    expect(statusesOf(legacy)).toEqual([200, 405]);
  });
});

describe("a route handler that returns through a helper", () => {
  it("answers with the responses the helper builds, and keeps its own calls", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app/api/cron/utils.ts",
      `
        export function logAndRespond(
          body: string,
          { status = 200 }: { status?: number } = {},
        ) {
          console.info(body);
          return new Response(body, { status });
        }
      `,
    );
    project.createSourceFile(
      "/app/api/cron/sync/route.ts",
      `
        import { logAndRespond } from "../utils";

        export async function POST(req: Request) {
          const job = await fetch("https://queue.example.com/next");
          if (!job.ok) {
            return logAndRespond("Queue unavailable.", { status: 503 });
          }
          return logAndRespond("Synced.");
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [nextjsFramework()],
    }).extractAll();

    const post = summaries.find(
      (s) => routeOf(s) === "POST /api/cron/sync",
    ) as BehavioralSummary;
    expect(statusesOf(post)).toEqual([200, 503]);
    for (const transition of post.transitions) {
      expect(
        transition.effects.map((effect) =>
          effect.type === "invocation" ? effect.callee : effect.type,
        ),
      ).toEqual(["fetch", "logAndRespond"]);
    }
  });
});

describe("an app-router handler that hands its route context on", () => {
  const ROUTE = "GET /api/teams/{id}";
  /** The status of `return result.response`, which only the callback decides. */
  const RETURNED = { type: "unresolved", sourceText: "result.response" };

  function routeFile(call: string): string {
    return `
      import { NextResponse } from "next/server";
      import { record } from "audit-log";
      import { execute } from "../../../../lib/execute";

      export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
        const { id } = await context.params;
        if (id === "none") {
          return NextResponse.json({ error: "missing" }, { status: 404 });
        }
        const result = await ${call};
        if (result === null) {
          return NextResponse.json({ error: "denied" }, { status: 403 });
        }
        return result.response;
      }
    `;
  }

  it("keeps its own statuses when a function it passes the context to hands it to a callback", async () => {
    const summaries = await extract({
      "/lib/execute.ts": `
        type RouteContext = { params: Promise<{ id: string }> };
        type Result = { response: Response } | null;

        export async function execute(
          handler: (args: { req: Request; context: RouteContext }) => Promise<Result>,
          req: Request,
          context: RouteContext,
        ): Promise<Result> {
          return await handler({ req, context });
        }
      `,
      "/app/api/teams/[id]/route.ts": routeFile(
        "execute(record, req, context)",
      ),
    });

    expect(statusCodesByRoute(summaries)).toEqual({
      [ROUTE]: [literal(404), literal(403), RETURNED],
    });
  });

  it("keeps its own statuses when it passes the context inside an object to a function that hands it to a callback", async () => {
    const summaries = await extract({
      "/lib/execute.ts": `
        type RouteContext = { params: Promise<{ id: string }> };
        type Result = { response: Response } | null;

        export async function execute({
          context,
          handler,
        }: {
          context: RouteContext;
          handler: (context: RouteContext) => Promise<Result>;
        }): Promise<Result> {
          return await handler(context);
        }
      `,
      "/app/api/teams/[id]/route.ts": routeFile(
        "execute({ context, handler: record })",
      ),
    });

    expect(statusCodesByRoute(summaries)).toEqual({
      [ROUTE]: [literal(404), literal(403), RETURNED],
    });
  });
});

describe("a pages API route that sets the status before res.json", () => {
  it("sends the status set on a line of its own", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/pages/api/items.ts",
      `
        import type { NextApiRequest, NextApiResponse } from "next";

        export default function handler(req: NextApiRequest, res: NextApiResponse) {
          if (req.method !== "GET") {
            res.status(405);
            return res.json({ error: "method" });
          }
          res.statusCode = 202;
          res.json({ ok: true });
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [nextjsFramework()],
    }).extractAll();

    expect(summaries.map(statusesOf)).toEqual([[202, 405]]);
  });

  it("sends through res.send, res.end and Node's own status writes", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/pages/api/items.ts",
      `
        import type { NextApiRequest, NextApiResponse } from "next";

        export default function handler(req: NextApiRequest, res: NextApiResponse) {
          if (req.method !== "POST") {
            res.status(405).end();
            return;
          }
          if (!req.body) {
            res.writeHead(400);
            res.end("missing");
            return;
          }
          if (req.query.draft) {
            res.status(202).send("queued");
            return;
          }
          if (req.query.quiet) {
            res.statusCode = 204;
            res.end();
            return;
          }
          res.send("made");
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [nextjsFramework()],
    }).extractAll();

    expect(summaries.map(statusesOf)).toEqual([[200, 202, 204, 400, 405]]);
    expect(summaries[0]?.confidence.level).toBe("high");
  });
});

describe("a pages API route that tests the request's method", () => {
  const GET = "res.status(200).json({ orders: [] })";
  const POST = "res.status(201).json({ id: 1 })";
  const OTHER = "res.status(405).end()";
  const SPLIT = { GET: [200], POST: [201], DELETE: [405] };

  const byMethod = (get: string, post: string): string =>
    `if (${get}) { return ${GET}; } if (${post}) { return ${POST}; } return ${OTHER};`;

  async function handler(
    body: string,
    parameters = "req: NextApiRequest",
  ): Promise<BehavioralSummary> {
    const summaries = await extract({
      "/pages/api/orders.ts": `
        import type { NextApiRequest, NextApiResponse } from "next";

        const handlers = {
          GET: (req: NextApiRequest, res: NextApiResponse) => ${GET},
          POST: (req: NextApiRequest, res: NextApiResponse) => ${POST},
        };

        export default function handler(${parameters}, res: NextApiResponse) {
          ${body}
        }
      `,
    });
    return summaries.find(isRoute) as BehavioralSummary;
  }

  function statusesFor(summary: BehavioralSummary): Record<string, number[]> {
    return Object.fromEntries(
      Object.keys(SPLIT).map((method) => [
        method,
        statusesOf(servingMethods(summary, [method])),
      ]),
    );
  }

  it.each([
    ["===", byMethod('req.method === "GET"', '"POST" === req.method')],
    [
      "!==",
      `if (req.method !== "GET" && req.method !== "POST") { return ${OTHER}; }
       if (req.method !== "GET") { return ${POST}; }
       return ${GET};`,
    ],
    [
      "else if",
      `if (req.method === "GET") { ${GET}; } else if (req.method === "POST") { ${POST}; } else { ${OTHER}; }`,
    ],
    [
      "a switch",
      `switch (req.method) { case "GET": return ${GET}; case "POST": return ${POST}; default: return ${OTHER}; }`,
    ],
    [
      "a const",
      `const method = req.method; ${byMethod('method === "GET"', 'method === "POST"')}`,
    ],
    [
      "a destructured name",
      `const { method } = req; ${byMethod('method === "GET"', 'method === "POST"')}`,
    ],
    [
      "a renamed one",
      `const { method: verb } = req; ${byMethod('verb === "GET"', 'verb === "POST"')}`,
    ],
    [
      "toUpperCase",
      `const method = req.method?.toUpperCase(); ${byMethod('method === "GET"', 'method === "POST"')}`,
    ],
    [
      "toLowerCase",
      byMethod(
        'req.method!.toLowerCase() === "get"',
        'req.method!.toLowerCase() === "post"',
      ),
    ],
    [
      "includes",
      byMethod(
        '["GET", "HEAD"].includes(req.method!)',
        '["POST"].includes(req.method!)',
      ),
    ],
  ])("splits its responses by method through %s", async (_, body) => {
    expect(statusesFor(await handler(body))).toEqual(SPLIT);
  });

  it("keeps every response when the parameter itself is destructured", async () => {
    const summary = await handler(
      byMethod('method === "GET"', 'method === "POST"'),
      "{ method }: NextApiRequest",
    );
    const every = [200, 201, 405];
    expect(statusesFor(summary)).toEqual({
      GET: every,
      POST: every,
      DELETE: every,
    });
  });

  it("reads a handler that calls a table of functions by method with low confidence", async () => {
    const summary = await handler(
      `const run = handlers[req.method as "GET" | "POST"];
       if (!run) { return ${OTHER}; }
       return run(req, res);`,
    );
    expect(summary.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "it sends its response through code suss didn't read",
    });
  });

  it("keeps every response of a table looked up by method", async () => {
    const summary = await handler(
      `const allowed = { GET: true, POST: false }[req.method as "GET" | "POST"];
       if (allowed) { return ${GET}; }
       return ${OTHER};`,
    );
    expect(statusesFor(summary)).toEqual({
      GET: [200, 405],
      POST: [200, 405],
      DELETE: [200, 405],
    });
  });
});

describe("a pages API route that hands its response on", () => {
  it("sends a stream piped into the response, and leaves one a library sends unread", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/pages/api/file.ts",
      `
        import type { NextApiRequest, NextApiResponse } from "next";
        import { createReadStream } from "node:fs";
        import { pipeline } from "node:stream/promises";

        export default async function handler(req: NextApiRequest, res: NextApiResponse) {
          await pipeline(createReadStream("a"), res);
        }
      `,
    );
    project.createSourceFile(
      "/pages/api/rendered.ts",
      `
        import type { NextApiRequest, NextApiResponse } from "next";
        import { render } from "some-renderer";

        export default function handler(req: NextApiRequest, res: NextApiResponse) {
          render(req, res);
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [nextjsFramework()],
    }).extractAll();

    expect(statusCodesByRoute(summaries)).toEqual({
      "* /api/file": [literal(200)],
      "* /api/rendered": [
        { type: "unresolved", sourceText: "render(req, res)" },
      ],
    });
  });
});

describe("server actions", () => {
  function actionsOf(summaries: BehavioralSummary[]): string[] {
    return summaries
      .filter((one) => one.kind === "action")
      .map((one) => one.identity.name)
      .sort();
  }

  it("makes every exported function of a use server file an action", async () => {
    const summaries = await extract({
      "/app/actions.ts": `
        "use server";

        export async function createOrder(sku: string, count: number) {
          return { sku, count };
        }

        export const cancelOrder = async (id: string) => {
          return id;
        };

        async function helper() {
          return null;
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual(["cancelOrder", "createOrder"]);
    const bound = summaries.find((one) => one.identity.name === "createOrder");
    expect(bound?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "function-call",
      module: "actions.ts",
      exportName: "createOrder",
    });
    const created = summaries.find(
      (one) => one.identity.name === "createOrder",
    );
    expect(
      created?.inputs.map((input) =>
        input.type === "parameter" ? input.name : input.type,
      ),
    ).toEqual(["sku", "count"]);
  });

  it("keeps the calls of an action that returns nothing", async () => {
    const summaries = await extract({
      "/app/billing.ts": `
        export async function openPortal(team: string): Promise<string> {
          return team;
        }
      `,
      "/app/actions.ts": `
        "use server";

        import { openPortal } from "./billing";

        declare function redirect(url: string): never;

        export const portalAction = async (team: string) => {
          const url = await openPortal(team);
          redirect(url);
        };
      `,
    });

    const action = summaries.find(
      (one) => one.identity.name === "portalAction",
    );
    const callees = action?.transitions.flatMap((t) =>
      t.effects.flatMap((effect) =>
        effect.type === "invocation" ? [effect.callee] : [],
      ),
    );
    expect(action?.transitions).toHaveLength(1);
    expect(action?.transitions[0]?.output).toEqual({
      type: "return",
      value: null,
    });
    expect(callees).toEqual(["openPortal", "redirect"]);
  });

  it("reads a function-level directive, inline actions included", async () => {
    const summaries = await extract({
      "/app/page.tsx": `
        export default function Page() {
          const submit = async (data: FormData) => {
            "use server";
            return data;
          };
          return <form action={submit} />;
        }

        export async function alsoServer() {
          "use server";
          return null;
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual(["alsoServer", "submit"]);
  });

  it("names an anonymous inline action by position and a property one by key", async () => {
    const summaries = await extract({
      "/app/form.tsx": `
        export default function Page() {
          const handlers = {
            submit: async (data: FormData) => {
              "use server";
              return data;
            },
          };
          const concise = async () => null;
          return (
            <form
              action={async () => {
                "use server";
                return handlers.submit(new FormData());
              }}
            />
          );
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual(["serverAction#0", "submit"]);
  });

  function placeOf(summaries: BehavioralSummary[], name: string): string {
    const found = summaries.find((one) => one.identity.name === name);
    return `${found?.location.file}:${found?.location.range.start}`;
  }

  it("reads an export list and a re-export, and names the default export default", async () => {
    const summaries = await extract({
      "/app/actions.ts": `
        "use server";

        export default async function submitOrder(form: FormData) {
          return form;
        }

        const refundOrder = async (id: string) => id;
        export { refundOrder };

        export { archiveOrder } from "./lib";
      `,
      "/app/lib.ts": `
        export async function archiveOrder(id: string) {
          return id;
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual([
      "archiveOrder",
      "default",
      "refundOrder",
    ]);
    const archived = summaries.find(
      (one) => one.identity.name === "archiveOrder",
    );
    expect(archived?.location.file).toBe("/app/lib.ts");
    expect(archived?.identity.boundaryBinding?.semantics).toMatchObject({
      module: "actions.ts",
      exportName: "archiveOrder",
    });
  });

  it("makes an anonymous default export an action named default", async () => {
    const summaries = await extract({
      "/app/anonymous.ts": `
        "use server";

        export default async function () {
          return null;
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual(["default"]);
  });

  it("reads an export a project wrapper builds as the function the wrapper runs, or else the closure it returns", async () => {
    const summaries = await extract({
      "/app/lib.ts": `
        import { unstable_cache } from "next/cache";

        export function withTeam(action: (form: FormData) => Promise<string>) {
          return async (form: FormData) => {
            if (!form.has("team")) {
              throw new Error("Team not found");
            }
            return action(form);
          };
        }

        export function cached(fn: (id: string) => Promise<string>) {
          const cachedFn = unstable_cache(fn, ["key"]);
          return async (id: string) => {
            return cachedFn(id);
          };
        }
      `,
      "/app/actions.ts": `
        "use server";

        import { cached, withTeam } from "./lib";

        export const checkout = withTeam(async (form) => {
          return String(form.get("price"));
        });

        export const history = cached(async (id) => id);
      `,
    });

    expect(actionsOf(summaries)).toEqual(["checkout", "history"]);
    expect(placeOf(summaries, "checkout")).toBe("/app/actions.ts:6");
    expect(placeOf(summaries, "history")).toBe("/app/lib.ts:15");
  });

  it("reads a directive in a declaration nested in a function and in a method", async () => {
    const summaries = await extract({
      "/app/page.tsx": `
        export default function Page() {
          async function archive(form: FormData) {
            "use server";
            return form;
          }
          return <form action={archive} />;
        }

        export class OrderForm {
          async save(form: FormData) {
            "use server";
            return form;
          }
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual(["archive", "save"]);
  });

  it("numbers anonymous actions in the order the file writes them", async () => {
    const summaries = await extract({
      "/app/page.tsx": `
        export default function Page() {
          return (
            <form
              action={async function () {
                "use server";
                return 1;
              }}
            >
              <button
                formAction={async () => {
                  "use server";
                  return 2;
                }}
              />
            </form>
          );
        }
      `,
    });

    expect(placeOf(summaries, "serverAction#0")).toBe("/app/page.tsx:5");
    expect(placeOf(summaries, "serverAction#1")).toBe("/app/page.tsx:11");
  });

  it("ignores the directive anywhere but the prologue", async () => {
    const summaries = await extract({
      "/app/lib.ts": `
        export function describeDirective() {
          return "use server";
        }
      `,
    });

    expect(actionsOf(summaries)).toEqual([]);
  });
});

describe("what the pack reads besides its routes", () => {
  const missingRoute = path.resolve(
    __dirname,
    "../../../../fixtures/missing-route-nextjs",
  );

  it("keys the cache on the config file above the files a run reads", () => {
    const inputs = nextjsFramework().discoveryInputs?.([
      path.join(missingRoute, "app/api/orders/[id]/totals/route.ts"),
      path.join(missingRoute, "lib/panel.ts"),
    ]);

    expect(inputs).toContain(path.join(missingRoute, "next.config.ts"));
  });

  it("states its pages, its public files, its config's rules and its middleware matcher", () => {
    const declared = nextjsFramework().servedBeside;

    expect(declared?.staticDirectories).toEqual(["public"]);
    expect(declared?.config?.rules.map((rule) => rule.key)).toEqual([
      "rewrites",
      "redirects",
    ]);
    expect(declared?.middleware?.files).toContain("src/proxy.ts");
    expect(declared?.patternSyntax).toBe("pathToRegexp");
  });
});
