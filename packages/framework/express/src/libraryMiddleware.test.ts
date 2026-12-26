/**
 * What a route gets from middleware suss has no function for: the
 * packages the list covers, any other package, and a guard of the
 * project's that suss can't follow. The statuses are the ones each
 * package's published source sends.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { expressFramework } from "./index.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

interface App {
  imports?: string;
  /** What comes before the route. */
  before?: string;
  /** The middleware listed on the route itself. */
  onRoute?: string;
  handler?: string;
  /** What comes after the route. */
  after?: string;
  dependencies?: Record<string, string>;
}

const DONE = "(req, res) => { res.status(200).json([]); }";

/** The route `/items`, on a router that the app mounts last. */
async function routeOf({
  imports = "",
  before = "",
  onRoute = "",
  handler = DONE,
  after = "",
  dependencies,
}: App): Promise<BehavioralSummary> {
  const project = createTestProject();
  if (dependencies !== undefined) {
    project
      .getFileSystem()
      .writeFileSync("/package.json", JSON.stringify({ dependencies }));
  }
  project.createSourceFile(
    "/app.ts",
    `
      import express from "express";
      ${imports}
      const app = express();
      const router = express.Router();
      ${before}
      router.get("/items", ${onRoute === "" ? "" : `${onRoute}, `}${handler});
      app.use(router);
      ${after}
    `,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
    cacheDir: null,
  }).extractAll();
  const route = summaries.find(
    ({ identity }) => identity.boundaryBinding?.semantics.name === "rest",
  );
  expect(route, "no route").toBeDefined();
  return route as BehavioralSummary;
}

/** Each status in turn, with a question mark behind one that may not be sent. */
function statusesOf({ transitions }: BehavioralSummary): string[] {
  return transitions.map(statusOf);
}

function statusOf({ output, confidence }: Transition): string {
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : "unread";
  return confidence?.level === "low" ? `${status}?` : status;
}

function gapsOf({ gaps }: BehavioralSummary): string[] {
  return gaps.map(({ description }) => description);
}

const PASSPORT = 'import passport from "passport";';

describe("middleware from a package on the list", () => {
  it.each([
    ['import helmet from "helmet";', "helmet()"],
    ['import helmet from "helmet";', "helmet.hsts({ maxAge: 60 })"],
    ['import { frameguard } from "helmet";', "frameguard()"],
    ['import cors from "cors";', 'cors({ origin: "https://example.com" })'],
    ['const morgan = require("morgan");', 'morgan("dev")'],
    ['import * as session from "express-session";', "session({ secret })"],
    ["", 'express.json({ limit: "1mb" })'],
    ["", 'express.static("public")'],
    ['import { urlencoded } from "body-parser";', "urlencoded()"],
    ['import bodyParser from "body-parser";', "bodyParser.json()"],
    [PASSPORT, "passport.initialize()"],
    ['import multer from "multer";', 'multer({ limits }).single("photo")'],
    ['import { body } from "express-validator";', 'body("email")'],
    [
      'import { body } from "express-validator";',
      'body("email").isEmail().normalizeEmail()',
    ],
    ['import { pinoHttp } from "pino-http";', "pinoHttp({ logger })"],
    [
      'import * as Sentry from "@sentry/node";',
      "Sentry.Handlers.errorHandler()",
    ],
    ['const xss = require("xss-clean");', "xss()"],
    ['import { xss } from "express-xss-sanitizer";', "xss()"],
    ['import nocache from "nocache";', "nocache()"],
    ['import * as requestIp from "request-ip";', "requestIp.mw()"],
    [
      'import httpContext from "express-http-context";',
      "httpContext.middleware",
    ],
    ['import layouts from "express-ejs-layouts";', "layouts"],
    [
      'import winston from "express-winston";',
      "winston.logger({ transports })",
    ],
    [
      'import promBundle from "express-prom-bundle";',
      "promBundle({ buckets })",
    ],
    ['import addRequestId from "express-request-id";', "addRequestId()"],
    [
      'import i18next from "i18next"; import * as i18n from "i18next-http-middleware";',
      "i18n.handle(i18next)",
    ],
    ['import * as rTracer from "cls-rtracer";', "rTracer.expressMiddleware()"],
    ['import swagger from "swagger-ui-express";', "swagger.serve"],
    [
      'import gzip from "express-static-gzip";',
      'gzip("dist", { index: false })',
    ],
    ['import sirv from "sirv";', 'sirv("public")'],
    [
      'import Rollbar from "rollbar"; const rollbar = new Rollbar({ accessToken });',
      "rollbar.errorHandler()",
    ],
    ['import lusca from "lusca";', "lusca.xframe('DENY')"],
  ])("leaves no gap, after %s, for %s", async (imports, written) => {
    for (const app of [
      { imports, before: `app.use(${written});` },
      { imports, onRoute: written },
      {
        imports,
        before: `const registered = ${written}; app.use(registered);`,
      },
    ]) {
      const route = await routeOf(app);
      expect(statusesOf(route)).toEqual(["200"]);
      expect(gapsOf(route)).toEqual([]);
    }
  });

  it.each([
    [
      'import OpenApiValidator from "express-openapi-validator";',
      'OpenApiValidator.middleware({ apiSpec: "./openapi.yaml" })',
      [400, 401, 403, 404, 405, 406, 413, 415, 500],
    ],
    [
      'import { celebrate, Segments } from "celebrate";',
      "celebrate({ [Segments.BODY]: schema })",
      [400, 500],
    ],
    [
      'import fileUpload from "express-fileupload";',
      "fileUpload({ abortOnLimit: true })",
      [413, 500],
    ],
    [
      'import graphqlUploadExpress from "graphql-upload/graphqlUploadExpress.mjs";',
      "graphqlUploadExpress({ maxFiles: 10 })",
      [400, 413],
    ],
    [
      'import { graphqlUploadExpress } from "graphql-upload";',
      "graphqlUploadExpress()",
      [400, 413],
    ],
    [
      'import { requiredScopes } from "express-oauth2-jwt-bearer";',
      'requiredScopes("read:items")',
      [401, 403],
    ],
    [
      'import { requiresAuth } from "express-openid-connect";',
      "requiresAuth()",
      [302, 401],
    ],
    [
      'import apicache from "apicache";',
      'apicache.middleware("5 minutes")',
      [304],
    ],
    [
      'const guard = require("express-jwt-permissions")();',
      'guard.check("admin")',
      [403],
    ],
    [
      'import { doubleCsrf } from "csrf-csrf"; const csrf = doubleCsrf({ getSecret });',
      "csrf.doubleCsrfProtection",
      [403],
    ],
    ['import lusca from "lusca";', "lusca.csrf()", [403]],
    [
      'import { clerkMiddleware } from "@clerk/express";',
      "clerkMiddleware()",
      [307, 400],
    ],
  ])(
    "lists the statuses its library may send, after %s, for %s",
    async (imports, written, statuses) => {
      const route = await routeOf({ imports, before: `app.use(${written});` });
      expect(statusesOf(route)).toEqual(["200"]);
      expect(gapsOf(route)).toEqual([]);
      const [wrapper] = readWrapperMetadata(route)?.applied ?? [];
      expect(wrapper?.library?.mayAlso).toMatchObject({ statuses });
    },
  );

  it.each([
    ["a strategy", 'passport.authenticate("jwt", { session: false })', "401"],
    [
      "a page to go to instead",
      'passport.authenticate("local", { failureRedirect: "/login" })',
      "302",
    ],
    [
      "an error to throw",
      'passport.authenticate("jwt", { failWithError: true })',
      "401",
    ],
    ["an account to connect", 'passport.authorize("github")', "401"],
  ])(
    "gives the route the status passport sends for %s",
    async (_form, guard, status) => {
      for (const app of [
        { before: `app.use(${guard});` },
        { before: `router.use(${guard});` },
        { onRoute: guard },
      ]) {
        const route = await routeOf({ imports: PASSPORT, ...app });
        expect(statusesOf(route)).toEqual([status, "200"]);
        expect(gapsOf(route)).toEqual([]);
      }
    },
  );

  it("leaves the responses to a callback the app passes to passport", async () => {
    const route = await routeOf({
      imports: PASSPORT,
      onRoute: 'passport.authenticate("jwt", (err, user) => { log(user); })',
    });
    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toEqual([]);
  });

  it.each([
    [
      'import rateLimit from "express-rate-limit";',
      "rateLimit({ max: 100 })",
      "429",
    ],
    [
      'import { rateLimit } from "express-rate-limit";',
      "rateLimit({ limit: 100, statusCode: 503 })",
      "503",
    ],
    [
      'import { rateLimit } from "express-rate-limit";',
      "rateLimit({ handler: (req, res) => slowDown(res) })",
      "unread",
    ],
    [
      'import { expressjwt } from "express-jwt";',
      "expressjwt({ secret, algorithms })",
      "401",
    ],
    ['import jwt from "express-jwt";', "jwt({ secret, algorithms })", "401"],
    [
      'import basicAuth from "express-basic-auth";',
      "basicAuth({ users })",
      "401",
    ],
    ['import auth from "http-auth";', "auth.connect(auth.basic(users))", "401"],
    [
      'import auth from "http-auth"; import authConnect from "http-auth-connect";',
      "authConnect(auth.basic(users))",
      "401",
    ],
    [
      'import { auth } from "express-oauth2-jwt-bearer";',
      "auth({ audience, issuerBaseURL })",
      "401",
    ],
  ])(
    "gives the route what its library sends, after %s, for %s",
    async (imports, written, status) => {
      const route = await routeOf({ imports, before: `app.use(${written});` });
      expect(statusesOf(route)).toEqual([status, "200"]);
    },
  );

  it("doesn't say a request is turned away on the paths `unless` leaves out", async () => {
    const route = await routeOf({
      imports: 'import { expressjwt } from "express-jwt";',
      before:
        'app.use(expressjwt({ secret, algorithms }).unless({ path: ["/items"] }));',
    });
    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toEqual([]);
  });
});

describe("middleware suss can't read", () => {
  const UNREAD = (callee: string, runs = "runs") =>
    `The middleware ${callee} ${runs} before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary`;

  it.each([
    [
      "a package that isn't on the list",
      { imports: 'import guard from "a-guard";', before: "app.use(guard());" },
      "guard",
    ],
    [
      "a member of one",
      {
        imports: 'import * as guards from "a-guard";',
        onRoute: 'guards.role("admin")',
      },
      "guards.role",
    ],
    [
      "a version the list doesn't cover",
      {
        imports: PASSPORT,
        onRoute: 'passport.authenticate("jwt")',
        dependencies: { passport: "0.2.0" },
      },
      "passport.authenticate",
    ],
    [
      "a function of the project's with no body to read",
      {
        imports: "declare function requireKey(): express.RequestHandler;",
        onRoute: "requireKey()",
      },
      "requireKey",
    ],
  ])("leaves a gap for %s", async (_form, app, callee) => {
    const route = await routeOf(app);
    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toEqual([UNREAD(callee)]);
  });

  it("gives the route each entry of a table the code picks one from, in doubt", async () => {
    const imports = `
      const guards = {
        open: (req, res, next) => { next(); },
        members: (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); },
        owners: (req, res, next) => { if (!req.owner) { res.status(403).end(); return; } next(); },
      };
    `;
    for (const app of [
      { imports, onRoute: "guards[process.env.MODE]" },
      { imports, before: "app.use(guards[process.env.MODE]);" },
    ]) {
      const route = await routeOf(app);
      expect(statusesOf(route)).toEqual(["401?", "403?", "200"]);
      expect(gapsOf(route)).toEqual([]);
    }
  });

  it("adds a gap for the entry of a table it can't read", async () => {
    const route = await routeOf({
      imports: `
        import guard from "a-guard";
        const guards = {
          members: (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); },
          owners: guard("owner"),
        };
      `,
      onRoute: "guards[process.env.MODE]",
    });
    expect(statusesOf(route)).toEqual(["401?", "200"]);
    expect(gapsOf(route)).toEqual([UNREAD("guard", "may run")]);
  });

  it("reads an entry the code adds to the table later", async () => {
    const route = await routeOf({
      imports: `
        const guards = { open: (req, res, next) => { next(); } };
        guards.members = (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); };
      `,
      onRoute: "guards[process.env.MODE]",
    });
    expect(statusesOf(route)).toEqual(["401?", "200"]);
    expect(gapsOf(route)).toEqual([]);
  });

  it("leaves a gap for a table with no entry it can see", async () => {
    const route = await routeOf({
      imports: "const guards = {}; fill(guards);",
      onRoute: "guards[process.env.MODE]",
    });
    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toHaveLength(1);
  });

  it.each([
    ["", "401"],
    // Another file may add to a list it can import.
    ["export ", "401?"],
  ])(
    "reads a list of guards passed to the route by its name, after %j",
    async (exported, status) => {
      const route = await routeOf({
        imports: `
          const check = (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); };
          ${exported}const protect = [check];
        `,
        onRoute: "protect",
      });
      expect(statusesOf(route)).toEqual([status, "200"]);
      expect(gapsOf(route)).toEqual([]);
    },
  );

  it("adds a gap for what the code adds to a list later", async () => {
    const route = await routeOf({
      imports: `
        const check = (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); };
        const protect: express.RequestHandler[] = [check];
        addGuards(protect);
      `,
      onRoute: "protect",
    });
    expect(statusesOf(route)).toEqual(["401?", "200"]);
    expect(gapsOf(route)).toEqual([UNREAD("protect", "may run")]);
  });

  it("keeps a guard registered at a path it can't read, in doubt", async () => {
    const route = await routeOf({
      imports: 'import guard from "a-guard";',
      before: "app.use(process.env.PREFIX, guard());",
    });
    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toEqual([UNREAD("guard", "may run")]);
  });

  it("reads the middleware a condition picks between, and leaves out `false`", async () => {
    const route = await routeOf({
      imports: PASSPORT,
      before:
        'app.use(...(process.env.OPEN ? [] : [passport.authenticate("jwt")]));',
    });
    expect(statusesOf(route)).toEqual(["401?", "200"]);
    expect(gapsOf(route)).toEqual([]);
  });

  it("doesn't take a router it can't follow for middleware", async () => {
    const route = await routeOf({
      imports: "declare const admin: { use(path: string): void };",
      before: 'app.use("/admin", admin);',
    });
    expect(gapsOf(route)).toEqual([]);
  });

  it("says an error handler it can't read runs when the route throws", async () => {
    const route = await routeOf({
      imports: `
        type OnError = (err: unknown, req: unknown, res: unknown, next: unknown) => void;
        declare function sendErrors(): OnError;
      `,
      handler:
        '(req, res) => { if (!req.query.ok) { throw new Error("no"); } res.status(200).json([]); }',
      after: "app.use(sendErrors());",
    });
    expect(gapsOf(route)).toEqual([
      "The error handler sendErrors runs when this route throws, and may change what the route sends. suss didn't read it, so what it sends is missing from this summary",
    ]);
  });

  it("takes a value with no type for middleware, which runs for the routes after it", async () => {
    const guard = "declare function pick(): unknown;";
    const before = await routeOf({
      imports: guard,
      before: "app.use(pick());",
    });
    const after = await routeOf({ imports: guard, after: "app.use(pick());" });
    expect(gapsOf(before)).toEqual([UNREAD("pick", "runs")]);
    expect(gapsOf(after)).toEqual([]);
  });

  it.each([
    "declare const versions: express.Router[];",
    'import { Router } from "express"; declare const versions: Router[];',
    'import type { Router } from "express"; declare function load(): Promise<{ versions: Router[] }>; const { versions } = await load();',
  ])(
    "doesn't take routers for middleware where Express isn't installed: %s",
    async (imports) => {
      const route = await routeOf({
        imports,
        before: "app.use(...versions);",
      });
      expect(gapsOf(route)).toEqual([]);
    },
  );
});

describe("a function that hands its request to a package's middleware", () => {
  it.each([
    [
      "all it does",
      `(req, res, next) => passport.authenticate("jwt")(req, res, next)`,
      ["401", "200"],
    ],
    [
      "the last thing it does",
      `(req, res, next) => { const options = { session: false }; passport.authenticate("jwt", options)(req, res, next); }`,
      ["401", "200"],
    ],
    [
      "one branch of it",
      `(req, res, next) => { if (req.query.open) { return next(); } return passport.authenticate("jwt")(req, res, next); }`,
      ["401?", "200"],
    ],
  ])("gives the route what that sends, as %s", async (_form, guard, sent) => {
    for (const app of [
      { before: `app.use(${guard});` },
      { onRoute: guard },
      { before: `const requireLogin = ${guard}; app.use(requireLogin);` },
    ]) {
      const route = await routeOf({ imports: PASSPORT, ...app });
      expect(statusesOf(route)).toEqual(sent);
      expect(gapsOf(route)).toEqual([]);
    }
  });

  it("leaves a gap when the route's own handler hands it to one suss can't read", async () => {
    const route = await routeOf({
      imports: 'import guard from "a-guard";',
      handler: "(req, res, next) => { guard()(req, res, next); }",
    });
    expect(gapsOf(route)).toContain(
      "This route's handler hands the request to the function guard, which may respond. suss didn't read it, so any response it sends is missing from this summary",
    );
  });

  it("says nothing when the project has the function", async () => {
    const route = await routeOf({
      imports:
        "const check = (req, res, next) => { if (!req.user) { res.status(401).end(); return; } next(); };",
      onRoute: "(req, res, next) => check(req, res, next)",
    });
    expect(statusesOf(route)).toEqual(["401", "200"]);
    expect(gapsOf(route)).toEqual([]);
  });
});
