import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, describe, expect, it } from "vitest";

import { readServedBesideMetadata } from "@suss/behavioral-ir";
import { testCompilerOptions } from "@suss/test-project";

import { createTypeScriptAdapter } from "./adapter.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";
import type { CompilerOptions } from "ts-morph";

const routeTerminals: PatternPack["terminals"] = [
  { kind: "return", match: { type: "returnStatement" }, extraction: {} },
];

/** A file-convention framework stating what it serves beside its routes, as the Next.js pack does. */
const nextLike: PatternPack = {
  name: "shop-next",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "fileConvention",
        filePattern: "**/app/**/route.{ts,js}",
        exportNames: ["GET", "POST"],
      },
      bindingExtraction: {
        method: { type: "fromExportName" },
        path: {
          type: "fromFilename",
          root: "app",
          dropBasenames: ["route", "page"],
          dynamic: "brackets",
        },
      },
    },
    {
      kind: "handler",
      match: {
        type: "fileConvention",
        filePattern: "**/pages/api/**/*.{ts,js}",
        exportNames: ["default"],
      },
      bindingExtraction: {
        method: { type: "literal", value: "*" },
        path: {
          type: "fromFilename",
          root: "pages",
          dropBasenames: ["index"],
          dynamic: "brackets",
        },
      },
    },
  ],
  terminals: routeTerminals,
  inputMapping: { type: "positionalParams", params: [] },
  servedBeside: {
    pages: [
      {
        filePattern: "**/app/**/page.{tsx,jsx}",
        path: {
          type: "fromFilename",
          root: "app",
          dropBasenames: ["route", "page"],
          dynamic: "brackets",
        },
      },
      {
        filePattern: "**/app/**/sitemap.ts",
        path: { type: "fromFilename", root: "app", dynamic: "brackets" },
        suffixed: true,
      },
    ],
    staticDirectories: ["public"],
    config: {
      files: ["shop.config.ts", "shop.config.mjs", "shop.config.js"],
      rules: [
        { key: "rewrites", by: "rewrite" },
        { key: "redirects", by: "redirect" },
      ],
      unread: ["basePath"],
    },
    middleware: {
      files: ["middleware.ts"],
      export: "config",
      property: "matcher",
    },
    patternSyntax: "pathToRegexp",
  },
};

const ROUTE = "export async function GET() { return Response.json({}); }\n";

let made: string[] = [];

afterEach(() => {
  for (const dir of made) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  made = [];
});

/** What the pack states beside its routes for a project written from these files. */
async function statedFor(
  files: Record<string, string>,
  pack: PatternPack = nextLike,
  compilerOptions: CompilerOptions = {},
): Promise<ServedBesideEntry[] | undefined> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-served-beside-")),
  );
  made.push(root);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { ...testCompilerOptions, ...compilerOptions },
  });
  project.addSourceFilesAtPaths([
    path.join(root, "**/*.ts"),
    path.join(root, "**/*.tsx"),
    ...(compilerOptions.allowJs === true ? [path.join(root, "**/*.js")] : []),
  ]);
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [pack],
    projectRoot: root,
  });
  const summaries = await adapter.extractAll();
  const route = summaries.find(
    (summary) => readServedBesideMetadata(summary) !== undefined,
  );
  return route === undefined
    ? undefined
    : readServedBesideMetadata(route)?.entries.map((entry) => ({
        ...entry,
        file: path.relative(root, entry.file),
      }));
}

describe("what a file-convention framework serves beside its routes", () => {
  it("lists its pages, its metadata files, its public files, its config's rules and its matcher", async () => {
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "app/orders/[id]/page.tsx":
        "export default function Page() { return null; }\n",
      "app/sitemap.ts": "export default function sitemap() { return []; }\n",
      "public/robots.txt": "",
      "shop.config.ts": `
        const config = {
          async rewrites() {
            return {
              beforeFiles: [{ source: "/old/:path*", destination: "/new/:path*" }],
              fallback: [{ source: "/((?!api/).*)", destination: "https://old.example.com" }],
            };
          },
          async redirects() {
            return [{ source: "/home", destination: "/", permanent: true }];
          },
        };
        export default config;
      `,
      "middleware.ts": `
        export const config = { matcher: ["/account/:path*", { source: "/admin/:path*" }] };
        export default function middleware() { return undefined; }
      `,
    });

    expect(
      entries?.map((entry) => [entry.by, entry.path ?? entry.pattern]),
    ).toEqual([
      ["page", "/orders/{id}"],
      ["page", "/sitemap{suffix*}"],
      ["static", "/robots.txt"],
      ["rewrite", "/old/:path*"],
      ["rewrite", "^\\/(?:(?:(?!api/).*))\\/?$"],
      ["redirect", "/home"],
      ["middleware", "/account/:path*"],
      ["middleware", "/admin/:path*"],
    ]);
  });

  it("covers every path when the config moves every route or spreads a key", async () => {
    const moved = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `export default { basePath: "/docs" };\n`,
    });
    const spread = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `import { base } from "shared-config";\nexport default { ...base };\n`,
    });

    expect(moved?.map((entry) => entry.by)).toEqual(["config"]);
    expect(spread?.map((entry) => entry.by)).toEqual(["config"]);
  });

  it("lists the function a config is wrapped in, and where", async () => {
    const wrapped = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `import { withPlugin } from "plugin";\nexport default withPlugin({});\n`,
    });

    expect(wrapped).toEqual([
      {
        by: "wrapper",
        file: expect.stringMatching(/shop\.config\.ts$/),
        line: 2,
        written: "withPlugin",
      },
    ]);
  });

  it("reads a config written with module.exports, in a program that takes JavaScript and in one that doesn't", async () => {
    const files = {
      "app/api/orders/route.ts": ROUTE,
      "shop.config.js": `
        const config = {
          async rewrites() {
            return [{ source: "/old/:path*", destination: "/new/:path*" }];
          },
        };
        module.exports = config;
      `,
    };
    const taken = await statedFor(files);
    const leftOut = await statedFor(files, nextLike, { allowJs: false });

    expect(taken?.map((entry) => [entry.by, entry.path])).toEqual([
      ["rewrite", "/old/:path*"],
    ]);
    expect(leftOut).toEqual(taken);
  });

  it("reads past a spread that cannot route a request, and not past one in a rule", async () => {
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `
        import { shared, legacy } from "shared-config";
        const common = { reactStrictMode: true };
        export default {
          ...common,
          images: { ...shared.images },
          env: { ...shared.env },
          webpack(config) {
            return { ...config, resolve: { ...config.resolve } };
          },
          async headers() {
            return [...shared.headers];
          },
          async rewrites() {
            return [{ source: "/old/:path*", ...legacy }];
          },
          async redirects() {
            return [{ source: "/home", destination: "/", permanent: true }];
          },
        };
      `,
    });

    expect(entries?.map((entry) => [entry.by, entry.path ?? null])).toEqual([
      ["rewrite", null],
      ["redirect", "/home"],
    ]);
  });

  it("says that a rule a host, a header or a cookie decides may not serve its path", async () => {
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `
        export default {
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
          async rewrites() {
            return [
              {
                source: "/beta/:path*",
                missing: [{ type: "cookie", key: "stable" }],
                destination: "/preview/:path*",
              },
            ];
          },
        };
      `,
    });

    const mayNotServe =
      "it asks for more than the path, such as a host or a header";
    expect(
      entries?.map(({ by, path, line, mayNotServe }) => ({
        by,
        path,
        line,
        mayNotServe,
      })),
    ).toEqual([
      { by: "rewrite", path: "/beta/:path*", line: 16, mayNotServe },
      { by: "redirect", path: "/docs/:path*", line: 6, mayNotServe },
    ]);
  });

  it("covers every path for a rule list it cannot read and a middleware with no matcher", async () => {
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "shop.config.ts": `
        const paths = ["/a"];
        export default {
          async rewrites() { return paths.map((source) => ({ source, destination: "/" })); },
          async redirects() { return [{ source: process.env.FROM, destination: "/" }]; },
        };
      `,
      "middleware.ts":
        "export default function middleware() { return undefined; }\n",
    });

    expect(entries?.map((entry) => [entry.by, entry.path ?? null])).toEqual([
      ["rewrite", null],
      ["redirect", null],
      ["middleware", "/{path*}"],
    ]);
  });

  it("covers the path of a route file it read no route from, and the method of an export that gave none", async () => {
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "app/api/session/route.ts": `
        import { makeHandlers } from "auth-kit";
        export const { GET, POST } = makeHandlers();
      `,
      "app/api/teams/route.ts": `
        import { makeHandlers } from "auth-kit";
        export async function GET() { return Response.json({}); }
        export const { POST } = makeHandlers();
      `,
      "pages/api/confirm.ts": `export { default } from "auth-kit";\n`,
      "pages/api/invite.ts": `export { default } from "../../lib/invite";\n`,
      "lib/invite.ts": `
        export default function invite(req, res) { return res.json({}); }
      `,
    });

    expect(
      entries?.map((entry) => [entry.by, entry.path, entry.methods ?? null]),
    ).toEqual([
      ["unread", "/api/session", null],
      ["unread", "/api/teams", ["POST"]],
      ["unread", "/api/confirm", null],
    ]);
  });

  it("reads the route and page files the program leaves out where its routes and pages are", async () => {
    // The project these tests build takes only `.ts` and `.tsx` files.
    const entries = await statedFor({
      "app/api/orders/route.ts": ROUTE,
      "app/api/legacy/route.js": "export async function POST() {}\n",
      "app/about/page.jsx": "export default function About() {}\n",
      "pages/api/new.ts": "export default function handler() {}\n",
      "pages/api/old.js": "export default function handler() {}\n",
      "scripts/app/route.js": "export async function GET() {}\n",
    });

    expect(
      entries?.map((entry) => [entry.by, entry.path, entry.methods ?? null]),
    ).toEqual([
      ["page", "/about", ["GET", "HEAD"]],
      ["unread", "/api/legacy", null],
      ["unread", "/api/old", null],
    ]);
  });

  it("reads a JavaScript config in a program that does not allow JavaScript", async () => {
    const config = `
      import { legacy } from "./legacy.mjs";
      const config = {
        async rewrites() {
          return [{ source: "/old/:path*", destination: "/new/:path*" }, legacy];
        },
      };
      export default config;
    `;
    const legacy = `export const legacy = { source: "/legacy", destination: "/" };\n`;
    const typesOnly = { allowJs: false };
    const module = await statedFor(
      {
        "app/api/orders/route.ts": ROUTE,
        "shop.config.mjs": config,
        "legacy.mjs": legacy,
      },
      nextLike,
      typesOnly,
    );
    const script = await statedFor(
      {
        "app/api/orders/route.ts": ROUTE,
        "shop.config.js": config,
        "legacy.mjs": legacy,
      },
      nextLike,
      typesOnly,
    );

    const read = [
      ["rewrite", "/old/:path*"],
      ["rewrite", "/legacy"],
    ];
    expect(module?.map((entry) => [entry.by, entry.path])).toEqual(read);
    expect(script?.map((entry) => [entry.by, entry.path])).toEqual(read);
  });

  it("says nothing for a pack that recognized no route", async () => {
    expect(
      await statedFor({ "lib/panel.ts": "export const x = 1;\n" }),
    ).toBeUndefined();
  });
});

/** A router framework stating which of its libraries serve requests when mounted, as the Express pack does. */
const expressLike: PatternPack = {
  name: "shop-express",
  protocol: "http",
  languages: ["typescript"],
  discovery: ["Router", "express"].map((importName) => ({
    kind: "handler",
    match: {
      type: "registrationCall" as const,
      importModule: "express",
      importName,
      registrationChain: [".get"],
    },
    bindingExtraction: {
      method: {
        type: "fromRegistration" as const,
        position: "methodName" as const,
      },
      path: { type: "fromArgument" as const, position: 0 },
    },
    mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
    requiresImport: ["express"],
  })),
  terminals: routeTerminals,
  inputMapping: { type: "positionalParams", params: [] },
  servedBeside: {
    servingCalls: [
      { module: "express", names: ["static"], by: "static" },
      {
        module: "http-proxy-middleware",
        names: ["createProxyMiddleware"],
        by: "proxy",
      },
      {
        module: "preflight",
        names: ["default"],
        by: "middleware",
        methods: ["OPTIONS"],
      },
    ],
    inert: ["listen"],
    packages: { cors: "nothing" },
  },
};

describe("what a router framework's mounts serve beside its routes", () => {
  it("lists static servers, proxies and mounts it cannot follow, and leaves plain middleware and the routers it mounts out", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express, { Router } from "express";
          import cors from "cors";
          import { createProxyMiddleware } from "http-proxy-middleware";
          import { legacyRoutes } from "./legacy";
          import reports from "./not-written";

          const app = express();
          const orders = Router();
          orders.get("/:id", (req, res) => res.json({}));

          function authenticate(req, res, next) { next(); }

          export function mountAll(prefix: string) {
            app.use(cors());
            app.use(express.static("public"));
            app.use("/api/orders", authenticate, orders);
            app.use("/assets", express.static("assets"));
            app.use("/proxy", createProxyMiddleware({ target: "http://backend" }));
            app.use("/legacy", legacyRoutes());
            app.use("/reports", reports);
            app.use(prefix, orders);
            app.listen(3000);
          }
        `,
        "src/legacy.ts": `
          import { Router } from "express";
          export function legacyRoutes() { return Router(); }
        `,
      },
      expressLike,
    );

    expect(
      entries?.map((entry) => [
        entry.by,
        entry.path ?? null,
        entry.methods ?? null,
      ]),
    ).toEqual([
      ["static", "/{path*}", ["GET", "HEAD"]],
      ["static", "/assets/{path*}", ["GET", "HEAD"]],
      ["proxy", "/proxy/{path*}", null],
      ["mount", "/reports/{path*}", null],
    ]);
  });

  it("lists what a mount without a readable prefix serves besides the router suss read", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express, { Router } from "express";
          import { createProxyMiddleware } from "http-proxy-middleware";
          import reports from "./not-written";

          const app = express();
          const orders = Router();
          orders.get("/list", (req, res) => res.json({}));

          export function mountAll(prefix: string) {
            app.use(prefix, orders);
            app.use(prefix, orders, createProxyMiddleware({ target: "http://backend" }));
            app.use(prefix, orders, reports);
            app.use(prefix, reports);
            app.listen(3000);
          }
        `,
      },
      expressLike,
    );

    expect(
      entries?.map((entry) => [entry.by, entry.path ?? null, entry.written]),
    ).toEqual([
      [
        "proxy",
        null,
        'app.use(prefix, orders, createProxyMiddleware({ target: "http://backend" }))',
      ],
      ["mount", null, "app.use(prefix, orders, reports)"],
      ["mount", null, "app.use(prefix, reports)"],
    ]);
  });

  it("lists a library's middleware for the methods the pack says it responds to", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express, { Router } from "express";
          import preflight from "preflight";

          const app = express();
          const orders = Router();
          orders.get("/:id", (req, res) => res.json({}));
          app.use(preflight());
          app.use("/api", preflight({ origin: "*" }), orders);
          app.listen(3000);
        `,
      },
      expressLike,
    );

    expect(
      entries?.map((entry) => [entry.by, entry.path, entry.methods]),
    ).toEqual([
      ["middleware", "/{path*}", ["OPTIONS"]],
      ["middleware", "/api/{path*}", ["OPTIONS"]],
    ]);
  });

  it("covers every path as well for a loop over a list of static folders that something adds to", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express, { Router } from "express";

          declare const settings: any;
          const app = express();
          app.get("/orders", (req, res) => res.json({}));
          const folders = [{ at: "/assets", from: "assets" }];
          if (settings.uploads) {
            folders.unshift({ at: "/uploads", from: settings.uploads });
          }
          folders.forEach((one) => { app.use(one.at, express.static(one.from)); });
          app.listen(3000);
        `,
      },
      expressLike,
    );

    expect(entries?.map((entry) => [entry.by, entry.path ?? null])).toEqual([
      ["static", "/assets/{path*}"],
      ["mount", null],
    ]);
  });

  it("covers every path for a router mounted under a default the deployment may replace, or under a value with no type", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express, { Router } from "express";

          declare const settings: any;
          const app = express();
          const carts = Router();
          carts.get("/:id", (req, res) => res.json({}));

          function audit(req, res, next) { next(); }

          app.use(process.env.SHOP_BASE ?? "", carts);
          app.use(settings.basePath, carts);
          app.use(audit, carts);
          app.use([audit], carts);
          app.use(carts, carts);
          app.use(settings.limiter);
          app.listen(3000);
        `,
      },
      expressLike,
    );

    expect(
      entries?.map((entry) => [entry.by, entry.path ?? null, entry.written]),
    ).toEqual([
      ["mount", null, 'app.use(process.env.SHOP_BASE ?? "", carts)'],
      ["mount", null, "app.use(settings.basePath, carts)"],
    ]);
  });
});

describe("where an app the pack builds goes", () => {
  const withRunner: PatternPack = {
    ...expressLike,
    servedBeside: {
      ...expressLike.servedBeside,
      runners: [
        {
          origin: "imported",
          importedFrom: ["node:http"],
          named: ["createServer"],
        },
      ],
    },
  };

  /** Each entry that covers any path, by what the source writes there and the methods it covers. */
  const unread = (entries: readonly ServedBesideEntry[] | undefined) =>
    (entries ?? [])
      .filter((entry) => entry.by === "unread")
      .map((entry) => [entry.written ?? null, entry.methods ?? null])
      .sort();

  /** What the source writes at each entry where any number of routes may be added. */
  const routersIn = (entries: readonly ServedBesideEntry[] | undefined) =>
    (entries ?? [])
      .filter((entry) => entry.routerUnread === true)
      .map((entry) => [entry.written, entry.path ?? null]);

  it.each<[string, string, [string, string | null][]]>([
    ["a package's function", "mountDocs(app);", []],
    ["a method of what a package makes", "new Admin().attach(app);", []],
    ["a function that wasn't found", "missing(app);", [["missing", null]]],
    [
      "a function picked by a key",
      "setups[process.env.SETUP](app);",
      [["setups[process.env.SETUP]", null]],
    ],
    [
      "a router another file didn't export",
      `app.use("/reports", reports);`,
      [[`app.use("/reports", reports)`, "/reports/{path*}"]],
    ],
    ["a method of the app the pack doesn't know", `app.frontend("/");`, []],
    ["middleware that isn't a router", "app.use(cors());", []],
  ])(
    "says where the project may add routes, for %s",
    async (_name, call, routers) => {
      const entries = await statedFor(
        {
          "src/server.ts": `
          import cors from "cors";
          import express from "express";
          import { Admin, mountDocs } from "docs-kit";
          import { missing, reports, setups } from "./not-written";

          const app = express();
          app.get("/orders", (req, res) => res.json({}));
          ${call}
        `,
        },
        withRunner,
      );

      expect(routersIn(entries)).toEqual(routers);
    },
  );

  it("covers any path wherever the app meets code suss does not read", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express from "express";
          import { mountDocs, wrap, describe } from "docs-kit";

          export const app = express();
          app.get("/orders", (req, res) => res.json({}));
          app.frontend("/");
          mountDocs(app);
          export const served = wrap(app);
          app.router.use(wrap);
          describe(app.title);
        `,
        "src/legacy.ts": `
          import { app } from "./server";

          app.get("/legacy", (req, res) => res.json({}));
        `,
      },
      withRunner,
    );

    expect(unread(entries)).toEqual([
      ["app.frontend", null],
      ["app.router.use", null],
      ["app.title", null],
      ["mountDocs", null],
      ["wrap", null],
    ]);
  });

  it("leaves out a listed method, a runner and the project's own function", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import http from "node:http";
          import express, { type Express } from "express";

          const app = express();
          app.get("/orders", (req, res) => res.json({}));

          function addHealth(server: Express) {
            server.get("/health", (req, res) => res.json({ ok: true }));
          }

          addHealth(app);
          http.createServer(app);
          app.listen(3000);
        `,
      },
      withRunner,
    );

    expect(unread(entries)).toEqual([]);
  });

  // Discovery doesn't list the routes these functions add, so the call has
  // to stay in the list, or a request to one is reported as going nowhere.
  const PAGES = {
    "src/pages.js": `
      function mountPages(app) {
        app.get("/notes.txt", (req, res) => res.status(200).json({ ok: true }));
      }
      function createPages(options) {
        return { mountPages };
      }
      module.exports = { createPages, mountPages, pages: { mountPages } };
    `,
  };

  const serverThat = (setup: string) => `
    const express = require("express");
    module.exports = function build(options) {
      const app = express();
      app.get("/orders", (req, res) => res.json({}));
      ${setup}
      return app;
    };
  `;

  it.each([
    [
      "an object from a function, through a constant",
      `const pages = require("./pages").createPages(options);
      pages.mountPages(app);`,
      "pages.mountPages",
    ],
    [
      "an object from a function, called directly",
      `require("./pages").createPages(options).mountPages(app);`,
      `require("./pages").createPages(options).mountPages`,
    ],
    [
      "a function taken out of an object a module exports",
      `const { mountPages } = require("./pages").pages;
      mountPages(app);`,
      "mountPages",
    ],
    [
      "a function with an argument bound to it",
      `const { mountPages } = require("./pages");
      mountPages.bind(null)(app);`,
      "mountPages.bind(null)",
    ],
  ])("covers any path at a call into %s", async (_name, setup, written) => {
    const entries = await statedFor(
      { "src/server.js": serverThat(setup), ...PAGES },
      withRunner,
      { allowJs: true },
    );

    expect(unread(entries)).toEqual([[written, null]]);
    expect(routersIn(entries)).toEqual([[written, null]]);
  });

  it("covers any path at each such call, and at one that is imported", async () => {
    const entries = await statedFor(
      {
        "src/server.ts": `
          import express from "express";
          import { createPages, pages } from "./pages";

          const app = express();
          app.get("/orders", (req, res) => res.json({}));
          const { mountPages } = pages;
          mountPages(app);
          const made = createPages();
          made.mountPages(app);
        `,
        "src/pages.ts": `
          import type { Express } from "express";

          function mountPages(app: Express) {
            app.get("/notes.txt", (req, res) => res.json({ ok: true }));
          }

          export const pages = { mountPages };
          export const createPages = () => ({ mountPages });
        `,
      },
      withRunner,
    );

    expect(unread(entries)).toEqual([
      ["made.mountPages", null],
      ["mountPages", null],
    ]);
  });

  it("keeps the mount of another app inside such a function", async () => {
    const entries = await statedFor(
      {
        "src/server.js": serverThat(`
          const { mountPages } = require("./pages").pages;
          mountPages(app);
        `),
        "src/pages.js": `
          const express = require("express");

          const mountPages = (app) => {
            const notes = express();
            notes.get("/today", (req, res) => res.json({ ok: true }));
            app.use("/notes", notes);
          };

          module.exports = { pages: { mountPages } };
        `,
      },
      withRunner,
      { allowJs: true },
    );

    expect(unread(entries)).toEqual([
      ["app.use", null],
      ["mountPages", null],
    ]);
  });

  it("leaves out a function taken out of a module, since discovery lists what it adds", async () => {
    const setup = `const { mountPages } = require("./pages");
      mountPages(app);`;
    const entries = await statedFor(
      { "src/server.js": serverThat(setup), ...PAGES },
      withRunner,
      { allowJs: true },
    );

    expect(unread(entries)).toEqual([]);
    expect(routersIn(entries)).toEqual([]);
  });
});

describe("what a decorator-wired framework serves through imported modules", () => {
  const modulePack: PatternPack = {
    name: "module-pack",
    languages: ["typescript"],
    protocol: "http",
    discovery: [
      {
        kind: "handler",
        match: {
          type: "decoratedRoute",
          importModule: "@test/nest",
          classDecorators: ["Controller"],
          methodDecoratorRouteMap: { Get: "GET" },
        },
        requiresImport: ["@test/nest"],
      },
    ],
    terminals: [
      {
        kind: "response",
        match: { type: "returnStatement", excludeCallReturns: false },
        extraction: { defaultStatusCode: 200 },
        whenFrameworkResponds: true,
      },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    servedBeside: {
      modules: {
        importModule: "@test/nest",
        decorator: "Module",
        keys: ["imports", "controllers"],
        forwardWrappers: ["forwardRef"],
      },
      packages: {
        "@test/nest": "nothing",
        "@test/config": "nothing",
        "@test/autoload": "routes",
        "@test/gql": { under: "/graphql", option: "path" },
        "@test/optional": { option: "exposeRoute" },
        "@test/fixed": { under: "/metrics" },
      },
    },
  };

  const nestStub = `
    export declare function Controller(prefix?: string): ClassDecorator;
    export declare function Get(path?: string): MethodDecorator;
    export declare function Module(meta?: unknown): ClassDecorator;
    export declare function forwardRef(fn: () => unknown): unknown;
  `;

  it("records unknown, routes, and path-configured package modules while ignoring local modules, inert packages, and test files", async () => {
    const entries = await statedFor(
      {
        "package.json": JSON.stringify({
          name: "module-app",
          dependencies: {
            "@test/nest": "1.0.0",
            "@test/config": "1.0.0",
            "@test/autoload": "1.0.0",
            "@test/gql": "1.0.0",
            "@test/optional": "1.0.0",
            "@test/fixed": "1.0.0",
            "@ext/backups": "1.0.0",
            "@ext/extra": "1.0.0",
          },
        }),
        "node_modules/@test/nest/index.d.ts": nestStub,
        "src/service.ts": `
          export class HelperService {}
        `,
        "src/local.module.ts": `
          import { Controller, Get, Module } from "@test/nest";
          import { DynamicModule } from "@ext/extra";

          @Controller("ping")
          export class PingController {
            @Get()
            ping() { return { ok: true }; }
          }

          @Module()
          export class BareModule {}

          @Module({ controllers: [PingController] })
          export class LocalModule {
            helper() { return 1; }
            static empty() { return; }
            static register() {
              const inner = () => ({ imports: [DynamicModule] });
              void inner;
              return { module: LocalModule, imports: [DynamicModule] };
            }
          }
        `,
        "src/app.module.ts": `
          import { Module, forwardRef } from "@test/nest";
          import { ConfigModule } from "@test/config";
          import { AutoloadModule } from "@test/autoload";
          import { GraphQLModule } from "@test/gql";
          import { OptionalModule } from "@test/optional";
          import { FixedModule } from "@test/fixed";
          import { BackupsModule, externalControllers } from "@ext/backups";
          import { LocalModule, PingController } from "./local.module";

          const dynamicPath = globalThis.String("x");
          const sharedImports = [ConfigModule.forRoot(), FixedModule];

          export class PlainClass {}

          @Module({
            imports: [
              ...sharedImports,
              LocalModule.register(),
              AutoloadModule,
              GraphQLModule.forRoot(),
              GraphQLModule.forRoot({ path: "/gql" }),
              GraphQLModule.forRoot({ path: dynamicPath }),
              OptionalModule,
              OptionalModule.forRoot({}),
              forwardRef(() => BackupsModule.forRootAsync({})),
              forwardRef(() => { return ConfigModule; }),
              forwardRef(),
            ],
            controllers: [PingController, ...externalControllers],
          })
          export class AppModule {}
        `,
        "src/app.spec.ts": `
          import { Module } from "@test/nest";
          import { BackupsModule } from "@ext/backups";

          @Module({ imports: [BackupsModule] })
          export class TestOnlyModule {}
        `,
      },
      modulePack,
      { experimentalDecorators: true },
    );

    expect(entries).toEqual([
      {
        by: "package",
        file: "src/app.module.ts",
        line: 12,
        written: "FixedModule",
        path: "/metrics/{path*}",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 20,
        written: "AutoloadModule",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 21,
        written: "GraphQLModule.forRoot()",
        path: "/graphql/{path*}",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 22,
        written: 'GraphQLModule.forRoot({ path: "/gql" })',
        path: "/gql/{path*}",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 23,
        written: "GraphQLModule.forRoot({ path: dynamicPath })",
        mayNotServe:
          "suss couldn't read the path that the package @test/gql serves",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 26,
        written: "BackupsModule.forRootAsync({})",
        mayNotServe:
          "suss doesn't know whether the package @ext/backups serves routes",
      },
      {
        by: "package",
        file: "src/app.module.ts",
        line: 30,
        written: "externalControllers",
        mayNotServe:
          "suss doesn't know whether the package @ext/backups serves routes",
      },
      {
        by: "package",
        file: "src/local.module.ts",
        line: 21,
        written: "DynamicModule",
        mayNotServe:
          "suss doesn't know whether the package @ext/extra serves routes",
      },
    ]);
  });

  it("handles cyclic spread arrays and modules without forwardWrappers", async () => {
    const bareModulePack: PatternPack = {
      ...modulePack,
      servedBeside: {
        modules: {
          importModule: ["@test/nest"],
          decorator: "Module",
          keys: ["imports"],
        },
      },
    };
    const entries = await statedFor(
      {
        "package.json": JSON.stringify({
          name: "cycle-app",
          dependencies: { "@test/nest": "1.0.0", "@ext/backups": "1.0.0" },
        }),
        "node_modules/@test/nest/index.d.ts": nestStub,
        "src/app.module.ts": `
          import { Controller, Get, Module } from "@test/nest";
          import { BackupsModule } from "@ext/backups";

          @Controller("ping")
          export class PingController {
            @Get()
            ping() { return { ok: true }; }
          }

          const loopA: unknown[] = [...loopB, BackupsModule];
          const loopB: unknown[] = [...loopA];

          @Module("not-an-object")
          export class OddModule {}

          @Module({ imports: loopA })
          export class AppModule {
            static broken() { return "not-an-object"; }
          }
        `,
      },
      bareModulePack,
      { experimentalDecorators: true },
    );

    expect(entries).toEqual([
      {
        by: "package",
        file: "src/app.module.ts",
        line: 11,
        written: "BackupsModule",
        mayNotServe:
          "suss doesn't know whether the package @ext/backups serves routes",
      },
    ]);
  });
});
