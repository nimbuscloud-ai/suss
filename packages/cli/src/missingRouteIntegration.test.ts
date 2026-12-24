/**
 * A route renamed on the server, with its client left calling the old
 * path, in a Next.js app, an Express app, and a Rails app a Worker calls
 * through a base URL its deployment sets. Each reports the one call
 * once. The Next.js app reports nothing once a rewrite covers the path,
 * a catch-all route could serve it, the client builds a segment from a
 * value and text, or its base URL is one nothing in the run sets.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  callsWith,
  edit,
  fixtureCopier,
  missingRoutes,
  OTHER_METHODS,
  railsAndWorker,
  typescript,
} from "./__fixtures__/missingRoute.js";

import type { Finding } from "@suss/behavioral-ir";

const copyOf = fixtureCopier("suss-missing-route-");

async function nextjsFindings(app: string): Promise<Finding[]> {
  return missingRoutes(app, [{ argv: typescript("nextjs", "fetch") }]);
}

const RENAMED =
  "loadSummary calls GET /api/orders/{id}/summary, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.";

describe("a Next.js app whose client calls a renamed route", () => {
  it("reports the call once, and none of the calls a page, a public file or a rewrite serves", async () => {
    const findings = await nextjsFindings(
      copyOf("missing-route-nextjs", "next"),
    );

    expect(findings.map((f) => f.description)).toEqual([RENAMED]);
    expect(findings[0]?.severity).toBe("error");
    expect(findings[0]?.consumer.summary).toBe("lib/panel.ts::loadSummary");
  }, 120_000);

  it("reports nothing once a rewrite covers the path", async () => {
    const app = copyOf("missing-route-nextjs", "next-rewrite");
    edit(
      path.join(app, "next.config.ts"),
      "return [",
      'return [{ source: "/api/orders/:id/summary", destination: "/orders" },',
    );

    expect(await nextjsFindings(app)).toEqual([]);
  }, 120_000);

  it("reports nothing when a catch-all route could serve the path", async () => {
    const app = copyOf("missing-route-nextjs", "next-catch-all");
    const catchAll = path.join(app, "app", "[...rest]");
    fs.mkdirSync(catchAll, { recursive: true });
    fs.writeFileSync(
      path.join(catchAll, "route.ts"),
      "export async function POST() {\n  return Response.json({ moved: true }, { status: 410 });\n}\n",
    );

    expect(await nextjsFindings(app)).toEqual([]);
  }, 120_000);

  it("reports nothing when the client builds a segment from a value and text", async () => {
    const app = copyOf("missing-route-nextjs", "next-mixed");
    edit(
      path.join(app, "lib", "panel.ts"),
      "`/api/orders/${id}/summary`",
      "`/api/orders/${id}.summary`",
    );

    expect(await nextjsFindings(app)).toEqual([]);
  }, 120_000);

  it("reports nothing when the client's base URL is one nothing in the run sets", async () => {
    const app = copyOf("missing-route-nextjs", "next-base");
    edit(
      path.join(app, "lib", "panel.ts"),
      "`/api/orders/${id}/summary`",
      "`${process.env.SHOP_API_URL}/api/orders/${id}/summary`",
    );

    expect(await nextjsFindings(app)).toEqual([]);
  }, 120_000);

  it("reports only the renamed route when other calls go under a base URL the deployment sets", async () => {
    const app = copyOf("missing-route-nextjs", "next-env-base");
    fs.writeFileSync(path.join(app, "lib", "env.ts"), SHOP_BASE_FILE);
    fs.writeFileSync(path.join(app, "lib", "remote.ts"), REMOTE_CALLS);

    const findings = await missingRoutes(app, [
      { argv: typescript("nextjs", "fetch", "axios") },
    ]);

    expect(findings.map((f) => f.description)).toEqual([RENAMED]);
  }, 120_000);

  it("reports only the renamed route beside a route file it does not read and a write to axios's default base", async () => {
    const app = copyOf("missing-route-nextjs", "next-unread");
    const auth = path.join(app, "pages", "api", "auth");
    fs.mkdirSync(auth, { recursive: true });
    fs.writeFileSync(
      path.join(auth, "confirm-email.ts"),
      'export { default } from "../../../lib/confirmEmail";\n',
    );
    fs.writeFileSync(path.join(app, "lib", "confirmEmail.ts"), CONFIRM_EMAIL);
    fs.writeFileSync(path.join(app, "lib", "setup.ts"), DEFAULT_BASE);
    fs.writeFileSync(path.join(app, "lib", "account.ts"), ACCOUNT_CALLS);

    const findings = await missingRoutes(app, [
      { argv: typescript("nextjs", "fetch", "axios") },
    ]);

    expect(findings.map((f) => f.description)).toEqual([RENAMED]);
  }, 120_000);

  it("reads a config the program leaves out, and doubts the call that a redirect for one host may serve", async () => {
    const app = copyOf("missing-route-nextjs", "next-config-js");
    fs.rmSync(path.join(app, "middleware.ts"));
    fs.rmSync(path.join(app, "next.config.ts"));
    fs.writeFileSync(path.join(app, "next.config.mjs"), CONFIG_MODULE);
    fs.appendFileSync(path.join(app, "lib", "panel.ts"), DOCS_CALL);

    const findings = await nextjsFindings(app);

    expect(
      findings.map(({ consumer, confidence }) => [
        consumer.summary,
        confidence?.level,
        ...(confidence?.reasons ?? []),
      ]),
    ).toEqual([
      ["lib/panel.ts::loadSummary", "high"],
      [
        "lib/panel.ts::openDocs",
        "low",
        "the redirect `/docs/:path*` at next.config.mjs:13 may serve this call: it asks for more than the path, such as a host or a header",
      ],
    ]);
  }, 120_000);
});

const CONFIRM_EMAIL = `export default async function confirmEmail(
  _req: unknown,
  res: { json: (body: unknown) => void },
) {
  res.json({ confirmed: true });
}
`;

const DEFAULT_BASE = `import axios from "axios";

export function configureApi() {
  axios.defaults.baseURL = process.env.SHOP_API_URL;
}
`;

// The shop serves neither path itself: the first goes to a route file
// suss does not read, and the second to the host the deployment sets.
const ACCOUNT_CALLS = `import axios from "axios";

export async function confirmEmail(token: string) {
  const res = await fetch("/api/auth/confirm-email", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
  return res.ok;
}

export async function listMembers() {
  return (await axios.get("/api/members")).data;
}
`;

// A config in JavaScript, which the fixture's tsconfig leaves out.
const CONFIG_MODULE = `const nextConfig = {
  webpack(config) {
    return { ...config, resolve: { ...config.resolve } };
  },
  async rewrites() {
    return [
      { source: "/legacy/:path*", destination: "https://old.example.com/:path*" },
    ];
  },
  async redirects() {
    return [
      {
        source: "/docs/:path*",
        has: [{ type: "host", value: "docs.example.com" }],
        destination: "https://example.com/docs/:path*",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
`;

const DOCS_CALL = `
export async function openDocs() {
  const res = await fetch("/docs/intro");
  return res.ok;
}
`;

const SHOP_BASE_FILE = `export const SHOP_BASE = process.env.SHOP_API_URL ?? "";
`;

// None of these paths is served by the shop, and each call goes to
// whatever host the deployment sets.
const REMOTE_CALLS = `import axios from "axios";

import { SHOP_BASE } from "./env";

const BASE = process.env.SHOP_API_URL || "";

const api = axios.create({ baseURL: process.env.SHOP_API_URL });
const fallbackApi = axios.create({ baseURL: BASE });

export async function listAccounts() {
  return (await api.get("/api/accounts")).data;
}

export async function listInvoices() {
  return (await fallbackApi.get("/api/invoices")).data;
}

export async function listTeams() {
  const res = await fetch(\`\${BASE}/api/teams\`);
  return res.json();
}

export async function listShared() {
  const res = await fetch(\`\${SHOP_BASE}/api/shared\`);
  return res.json();
}

class Links {
  private base = process.env.LINK_API_URL || "";

  async create() {
    const res = await fetch(\`\${this.base}/api/links\`, { method: "POST" });
    return res.json();
  }
}

export const links = new Links();

async function shopGet(path: string) {
  const res = await fetch(\`\${BASE}\${path}\`);
  return res.json();
}

export async function listWrapped() {
  return shopGet("/api/wrapped");
}
`;

describe("a client that sends a method the route doesn't list", () => {
  it("reports none but DELETE in a Next.js app, which responds to HEAD and OPTIONS at a GET route", async () => {
    const app = copyOf("missing-route-nextjs", "next-methods");
    fs.appendFileSync(
      path.join(app, "lib", "panel.ts"),
      callsWith("/api/orders/\${id}/totals", OTHER_METHODS),
    );

    expect((await nextjsFindings(app)).map(calledFrom)).toEqual([
      "loadSummary",
      "sendDELETE",
    ]);
  }, 120_000);

  it("reports none but DELETE in an Express app, which responds to HEAD and OPTIONS at a GET route", async () => {
    const app = copyOf("missing-route-express", "express-methods");
    fs.appendFileSync(
      path.join(app, "src", "panel.ts"),
      callsWith("/api/orders/\${id}/totals", OTHER_METHODS),
    );

    expect((await expressFindings(app)).map(calledFrom)).toEqual([
      "loadSummary",
      "sendDELETE",
    ]);
  }, 120_000);

  it("reports an OPTIONS call to a path without a route in an Express app, until cors() responds to it", async () => {
    const app = copyOf("missing-route-express", "express-cors");
    fs.appendFileSync(
      path.join(app, "src", "panel.ts"),
      callsWith("/api/orders/\${id}/summary", ["OPTIONS"]),
    );
    expect((await expressFindings(app)).map(calledFrom)).toEqual([
      "loadSummary",
      "sendOPTIONS",
    ]);

    edit(
      serverOf(app),
      "app.use(express.json());",
      "app.use(cors());\napp.use(express.json());",
    );
    edit(
      serverOf(app),
      'import express from "express";',
      'import cors from "cors";\nimport express from "express";',
    );
    expect((await expressFindings(app)).map(calledFrom)).toEqual([
      "loadSummary",
    ]);
  }, 120_000);

  it("reports DELETE and OPTIONS in a Rails app, which serves only HEAD with a GET route, until middleware is added", async () => {
    const app = copyOf("missing-route-rails", "rails-methods");
    fs.appendFileSync(
      path.join(app, "web", "src", "storefront.ts"),
      callsWith(
        "\${process.env.SHOP_API_URL}/orders/\${id}/totals",
        OTHER_METHODS,
      ),
    );
    expect((await railsFindings(app)).map(calledFrom)).toEqual([
      "loadSummary",
      "sendOPTIONS",
      "sendDELETE",
    ]);

    fs.mkdirSync(path.join(app, "config", "initializers"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(app, "config", "initializers", "cors.rb"),
      CORS_INITIALIZER,
    );
    expect(await railsFindings(app)).toEqual([]);
  }, 120_000);
});

const CORS_INITIALIZER = `Rails.application.config.middleware.insert_before 0, Rack::Cors do
  allow do
    origins "*"
    resource "*", headers: :any, methods: [:get, :post, :options]
  end
end
`;

/** The function whose call the finding is about. */
function calledFrom(finding: Finding): string {
  return finding.consumer.summary.split("::")[1] ?? "";
}

describe("an Express app whose client calls a renamed route", () => {
  it("reports the call once, and not the one its static mount serves", async () => {
    const app = copyOf("missing-route-express", "express");
    const findings = await missingRoutes(app, [
      { argv: typescript("express", "fetch") },
    ]);

    expect(findings.map((f) => f.description)).toEqual([EXPRESS_RENAMED]);
  }, 120_000);

  it.each([
    [
      "a method the pack does not read is called on the app",
      "unread-method",
      ['app.frontend("/");'],
    ],
    [
      "a route is added at a path suss can't read",
      "unread-path",
      [
        'import { PATHS } from "@shop/paths";',
        "app.get(PATHS.summary, (req, res) => res.json({}));",
      ],
    ],
    [
      "the app is handed to a library call",
      "library-call",
      ['import { mountDocs } from "docs-kit";', "mountDocs(app);"],
    ],
    [
      "a library wraps the app",
      "wrapped",
      [
        'import { edgeProxy } from "edge-kit";',
        "export const served = edgeProxy(app);",
      ],
    ],
    [
      "a route is added on the app in a file that does not import Express",
      "imported-app",
      ["export { app };", "", 'import "./legacy";'],
      [
        'import { app } from "./server";',
        "",
        'app.get("/api/orders/:id/summary", (req, res) => res.json({}));',
      ],
    ],
    [
      "the project's own class keeps the app and adds a route to it later",
      "kept-app",
      ['import { Legacy } from "./legacy";', "", "new Legacy(app).add();"],
      [
        "export class Legacy {",
        "  constructor(private readonly kept: any) {}",
        "",
        "  add() {",
        '    this.kept.get("/api/orders/:id/summary", (req: any, res: any) => res.json({}));',
        "  }",
        "}",
      ],
    ],
    [
      "a function taken out of an object adds the route",
      "taken-out",
      [
        'import { pages } from "./legacy";',
        "",
        "const { addSummary } = pages;",
        "addSummary(app);",
      ],
      [
        "function addSummary(server: any) {",
        '  server.get("/api/orders/:id/summary", (req: any, res: any) => res.json({}));',
        "}",
        "",
        "export const pages = { addSummary };",
      ],
    ],
    [
      "a function of an object another function returns adds the route",
      "made-object",
      [
        'import { createPages } from "./legacy";',
        "",
        "const pages = createPages();",
        "pages.addSummary(app);",
      ],
      [
        "export function createPages() {",
        "  function addSummary(server: any) {",
        '    server.get("/api/orders/:id/summary", (req: any, res: any) => res.json({}));',
        "  }",
        "  return { addSummary };",
        "}",
      ],
    ],
  ])(
    "reports nothing once %s",
    async (_label, slug, lines, legacy = []) => {
      const app = copyOf("missing-route-express", `express-${slug}`);
      fs.appendFileSync(serverOf(app), ["", ...lines, ""].join("\n"));
      if (legacy.length > 0) {
        fs.writeFileSync(
          path.join(app, "src", "legacy.ts"),
          [...legacy, ""].join("\n"),
        );
      }

      expect(await expressFindings(app)).toEqual([]);
    },
    120_000,
  );

  it("still reports the call when the app gets a setting and is served by an HTTP server and a test client", async () => {
    const app = copyOf("missing-route-express", "express-runners");
    edit(serverOf(app), "app.listen(3000);", "");
    fs.appendFileSync(
      serverOf(app),
      [
        "",
        'import http from "node:http";',
        'import request from "supertest";',
        "",
        'app.set("trust proxy", true);',
        'app.locals.title = "orders";',
        "http.createServer(app).listen(3000);",
        'export const probe = request(app).get("/api/orders/1/totals");',
        "",
      ].join("\n"),
    );

    expect(
      (await expressFindings(app)).map((finding) => finding.description),
    ).toEqual([EXPRESS_RENAMED]);
  }, 120_000);

  it.each([
    [
      "whose file imports Express",
      "typed",
      ['import type { Express } from "express";', "", "type Server = Express;"],
    ],
    [
      "whose file doesn't import Express",
      "untyped",
      [
        "interface Server {",
        "  get(path: string, handler: (req: unknown, res: { json(body: unknown): void }) => void): void;",
        "}",
      ],
    ],
  ])(
    "still reports the call when the app is passed to the project's own function that adds routes, %s",
    async (_label, slug, typing) => {
      const app = copyOf(
        "missing-route-express",
        `express-project-setup-${slug}`,
      );
      fs.writeFileSync(
        path.join(app, "src", "health.ts"),
        [
          ...typing,
          "",
          "export function addHealth(server: Server) {",
          '  server.get("/health", (req, res) => res.json({ ok: true }));',
          "}",
          "",
        ].join("\n"),
      );
      fs.appendFileSync(
        serverOf(app),
        [
          "",
          'import { addHealth } from "./health";',
          "",
          "addHealth(app);",
          "",
        ].join("\n"),
      );

      expect(
        (await expressFindings(app)).map((finding) => finding.description),
      ).toEqual([EXPRESS_RENAMED]);
    },
    120_000,
  );
});

const EXPRESS_RENAMED =
  "loadSummary calls GET /api/orders/{id}/summary, and orders-api, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.";

function serverOf(app: string): string {
  return path.join(app, "src", "server.ts");
}

async function expressFindings(app: string): Promise<Finding[]> {
  return missingRoutes(app, [{ argv: typescript("express", "fetch") }]);
}

describe("a Rails app a Worker calls through the base URL its deployment sets", () => {
  it("reports the call once, and not one under a mounted engine, one to a controller suss does not read, or a Ruby call under a base the deployment sets", async () => {
    const findings = await railsFindings(
      copyOf("missing-route-rails", "rails"),
    );

    expect(findings.map((f) => f.description)).toEqual([
      "loadSummary calls GET /orders/{id}/summary, and the service it calls does not serve that path. Every call gets a 404. Routes nearby: GET /orders/{id}/totals.",
    ]);
  }, 120_000);

  it.each([
    [
      "the app loads its gems with Bundler.require",
      "bundler",
      "application.rb",
      [
        'require "rails"',
        "",
        "Bundler.require(*Rails.groups)",
        "",
        "module Shop",
        "  class Application < Rails::Application",
        "  end",
        "end",
      ],
    ],
    [
      "an initializer adds middleware",
      "middleware",
      "initializers/legacy.rb",
      ["Rails.application.config.middleware.use LegacySummary"],
    ],
  ])(
    "reports nothing once %s",
    async (_label, slug, file, lines) => {
      const app = copyOf("missing-route-rails", `rails-${slug}`);
      const at = path.join(app, "config", file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, [...lines, ""].join("\n"));

      expect(await railsFindings(app)).toEqual([]);
    },
    120_000,
  );
});

/** The Rails app's summaries, and the Worker's with its deployment, checked together. */
async function railsFindings(app: string): Promise<Finding[]> {
  return missingRoutes(app, railsAndWorker(app, "faraday"));
}
