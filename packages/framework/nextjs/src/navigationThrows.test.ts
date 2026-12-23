import { describe, expect, it } from "vitest";

import { extract, outcome, outcomesOf } from "./__fixtures__/outcomes.js";

const ROUTE = "app/api/orders/[id]/route.ts";

function route(imports: string, body: string): Record<string, string> {
  return {
    [ROUTE]: `
      ${imports}
      import { find, role } from "../../../../lib/store";
      export async function GET(request: Request) {
        ${body}
      }
    `,
  };
}

describe("a route handler that calls a function of next/navigation", () => {
  it.each([
    ["redirect", `redirect("/login")`, "307"],
    ["permanentRedirect", `permanentRedirect("/login")`, "308"],
    ["notFound", "notFound()", "404"],
    ["forbidden", "forbidden()", "403 in doubt"],
    ["unauthorized", "unauthorized()", "401 in doubt"],
  ])("ends the path at %s with its status", async (name, call, status) => {
    expect(
      await outcomesOf(
        "GET",
        route(
          `import { ${name} } from "next/navigation";`,
          `const order = await find("1");
           if (!order) { ${call}; }
           return Response.json(order);`,
        ),
      ),
    ).toEqual([status, "200"]);
  });

  it("says which setting the 403 depends on", async () => {
    const [unit] = await extract(
      route(`import { forbidden } from "next/navigation";`, "forbidden();"),
    );
    expect(unit?.transitions[0]?.confidence?.reason).toContain(
      "experimental.authInterrupts",
    );
  });

  it("reads `return notFound()` as one 404", async () => {
    expect(
      await outcomesOf(
        "GET",
        route(
          `import { notFound } from "next/navigation";`,
          `const order = await find("1");
           if (!order) { return notFound(); }
           return Response.json(order);`,
        ),
      ),
    ).toEqual(["404", "200"]);
  });

  it("follows the call under another name and through the whole module", async () => {
    expect(
      await outcomesOf(
        "GET",
        route(
          `import { notFound as missing } from "next/navigation";
           import * as navigation from "next/navigation";`,
          `const order = await find("1");
           if (!order) { missing(); }
           if (role(request) !== "admin") { navigation.redirect("/login"); }
           return Response.json(order);`,
        ),
      ),
    ).toEqual(["404", "307", "200"]);
  });

  it("leaves a project's own function of the same name alone", async () => {
    expect(
      await outcomesOf("GET", {
        "lib/respond.ts":
          "export function notFound() { return Response.json({}, { status: 410 }); }",
        ...route(
          `import { notFound } from "../../../../lib/respond";`,
          "return notFound();",
        ),
      }),
    ).toEqual(["410"]);
  });

  it("reads one a concise arrow returns", async () => {
    expect(
      await outcomesOf("GET", {
        [ROUTE]: `
          import { redirect } from "next/navigation";
          export const GET = () => redirect("/login");
        `,
      }),
    ).toEqual(["307"]);
  });

  it("goes to a catch around the call the way a throw statement does", async () => {
    const inTry = (ending: string) =>
      extract(
        route(
          `import { notFound } from "next/navigation";`,
          `try {
             const order = await find("1");
             if (!order) { ${ending} }
             return Response.json(order);
           } catch (error) {
             return Response.json({ error: "failed" }, { status: 502 });
           }`,
        ),
      );
    const [called] = await inTry("notFound();");
    const [thrown] = await inTry(`throw new Error("missing");`);
    expect(called?.transitions.map(outcome)).toEqual(["200", "502", "502"]);
    expect(
      called?.transitions.map(({ conditions, output }) => [conditions, output]),
    ).toEqual(
      thrown?.transitions.map(({ conditions, output }) => [conditions, output]),
    );
  });

  it("gets past a catch that rethrows what it caught", async () => {
    expect(
      await outcomesOf(
        "GET",
        route(
          `import { notFound } from "next/navigation";`,
          `try {
             const order = await find("1");
             if (!order) { notFound(); }
             return Response.json(order);
           } catch (error) {
             throw error;
           }`,
        ),
      ),
    ).toEqual(["200", "throw error", "404"]);
  });

  it("gets past a catch that takes another class", async () => {
    expect(
      await outcomesOf(
        "GET",
        route(
          `import { notFound } from "next/navigation";
           class Closed extends Error {}`,
          `try {
             const order = await find("1");
             if (!order) { notFound(); }
             return Response.json(order);
           } catch (error) {
             if (error instanceof Closed) {
               return Response.json({ error: "closed" }, { status: 409 });
             }
             throw error;
           }`,
        ),
      ),
    ).toContain("404");
  });

  it("gives the route the status a helper's call throws", async () => {
    expect(
      await outcomesOf("GET", {
        "lib/guard.ts": `
          import { forbidden, redirect } from "next/navigation";
          import { role } from "./store";
          export function requireAdmin(request: Request) {
            const mine = role(request);
            if (!mine) { redirect("/login"); }
            if (mine !== "admin") { forbidden(); }
          }
        `,
        ...route(
          `import { requireAdmin } from "../../../../lib/guard";`,
          `requireAdmin(request);
           return Response.json({ ok: true });`,
        ),
      }),
    ).toEqual(["200", "307", "403 in doubt"]);
  });
});

describe("a call to next/navigation outside a route handler", () => {
  it("is a 500 in a pages handler, where Next.js doesn't read the throw", async () => {
    expect(
      await outcomesOf("handler", {
        "pages/api/orders.ts": `
          import { redirect } from "next/navigation";
          export default function handler(req: any, res: any) {
            if (!req.query.id) { redirect("/orders"); }
            res.status(200).json({ ok: true });
          }
        `,
      }),
    ).toEqual(["500", "200"]);
  });

  it("ends a server action without a status for a redirect", async () => {
    const [action] = await extract({
      "app/actions.ts": `
        "use server";
        import { notFound, redirect } from "next/navigation";
        import { find } from "../lib/store";
        export async function open(id: string) {
          const order = await find(id);
          if (!order) { notFound(); }
          redirect("/orders");
        }
      `,
    });
    expect(action?.transitions.map(({ output }) => output)).toEqual([
      expect.objectContaining({ type: "throw", statusWhenUncaught: 404 }),
      expect.not.objectContaining({ statusWhenUncaught: expect.anything() }),
    ]);
    expect(action?.transitions.map(outcome)).toEqual([
      "throw notFound",
      "throw redirect",
    ]);
  });
});
