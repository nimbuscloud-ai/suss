/**
 * What an app serves besides the routes suss reads, when it is handed
 * something from another package.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readServedBesideMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { expressFramework } from "./index.js";

const PACKAGES = [
  "@sentry/node",
  "@trpc/server",
  "express",
  "express-openapi-validator",
  "express-openid-connect",
  "helmet",
  "serve-favicon",
  "shop-payments",
  "sirv",
  "swagger-ui-express",
];

/** Each entry as `by methods path`, with `*` for any path or method and what follows a `?` for why it may not serve anything. */
async function servedBeside(code: string): Promise<string[]> {
  const project = createTestProject();
  project.getFileSystem().writeFileSync(
    "/app/package.json",
    JSON.stringify({
      name: "shop",
      dependencies: Object.fromEntries(PACKAGES.map((name) => [name, "1.0.0"])),
    }),
  );
  project.createSourceFile(
    "/app/src/app.ts",
    `import express from "express";
     const app = express();
     app.get("/health", (req, res) => { res.json({ ok: true }); });
     ${code}`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
    projectRoot: "/app",
  }).extractAll();
  const [stated] = summaries.flatMap(
    (one) => readServedBesideMetadata(one) ?? [],
  );
  return (stated?.entries ?? []).map(({ by, methods, path, mayNotServe }) => {
    const doubt = mayNotServe === undefined ? "" : ` ? ${mayNotServe}`;
    return `${by} ${methods?.join("|") ?? "*"} ${path ?? "*"}${doubt}`;
  });
}

const UNKNOWN =
  "suss doesn't know whether the package shop-payments serves routes";

describe("what a value from another package serves", () => {
  it.each([
    [
      "nothing for middleware that hands every request on",
      `import helmet from "helmet"; app.use(helmet());`,
      [],
    ],
    [
      "nothing for a package that is only on the list of middleware",
      `import * as Sentry from "@sentry/node";
       app.use(Sentry.expressErrorHandler());`,
      [],
    ],
    [
      "every path for middleware that serves some of its own",
      `import { auth } from "express-openid-connect"; app.use(auth());`,
      ["package * /{path*}"],
    ],
    [
      "maybe some path for middleware that serves one with an option",
      `import * as validator from "express-openapi-validator";
       app.use(validator.middleware({ apiSpec }));`,
      [
        "package * /{path*} ? suss doesn't know whether the package express-openapi-validator serves routes",
      ],
    ],
    [
      "the files of a folder",
      `import sirv from "sirv"; app.use("/files", sirv("public"));`,
      ["static GET|HEAD /files/{path*}"],
    ],
    [
      "every path for a package that serves routes",
      `import { createExpressMiddleware } from "@trpc/server/adapters/express";
       app.use("/trpc", createExpressMiddleware({ router: {} }));`,
      ["package * /trpc/{path*}"],
    ],
    [
      "every path for each value of a call that hands the app several",
      `import * as docs from "swagger-ui-express";
       app.use("/docs", docs.serve, docs.setup({}));`,
      ["package * /docs/{path*}", "package * /docs/{path*}"],
    ],
    [
      "one path for a package that serves one",
      `import favicon from "serve-favicon"; app.use(favicon("shop.ico"));`,
      ["package * /favicon.ico/{path*}"],
    ],
    [
      "maybe some path for a package suss doesn't know",
      `import payments from "shop-payments"; app.use(payments());`,
      [`package * /{path*} ? ${UNKNOWN}`],
    ],
    [
      "maybe a path under its prefix for a package suss doesn't know",
      `const payments = require("shop-payments"); app.use("/pay", payments);`,
      [`package * /pay/{path*} ? ${UNKNOWN}`],
    ],
    [
      "nothing for middleware the project writes",
      "app.use((req, res, next) => { next(); });",
      [],
    ],
    [
      "nothing for the RegExp that such middleware has for a path",
      `app.use(new RegExp("^/logged"), (req, res, next) => { next(); });`,
      [],
    ],
    [
      "the middleware's paths, and nothing for the RegExp in front of it",
      `app.use(new RegExp("^/status"), (req, res) => { res.send("ok"); });`,
      ["middleware * /{path*}"],
    ],
  ])("is %s", async (_what, code, expected) => {
    expect(await servedBeside(code)).toEqual(expected);
  });

  it("is under each path its router is mounted at", async () => {
    expect(
      await servedBeside(
        `import payments from "shop-payments";
         const inner = express.Router();
         inner.use("/pay", payments());
         inner.use("/files", express.static("files"));
         const outer = express.Router();
         outer.use("/shop", inner);
         app.use("/api", outer);
         app.use("/v2", outer);`,
      ),
    ).toEqual([
      `package * /api/shop/pay/{path*} ? ${UNKNOWN}`,
      `package * /v2/shop/pay/{path*} ? ${UNKNOWN}`,
      "static GET|HEAD /api/shop/files/{path*}",
      "static GET|HEAD /v2/shop/files/{path*}",
    ]);
  });
});
