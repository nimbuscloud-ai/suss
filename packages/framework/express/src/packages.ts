/**
 * Whether the packages an Express app is handed something from serve
 * routes. Every package in `EXPRESS_MIDDLEWARE` counts as one that adds no
 * route, so the two lists don't repeat each other. One there that also
 * serves a path of its own needs an entry below as well. suss doesn't know
 * about any other package, so leave one out when its source doesn't settle
 * it. All of them were read in their latest version of 2026-12-26.
 */

import { EXPRESS_MIDDLEWARE } from "./libraryMiddleware.js";

import type { PackageAdds } from "@suss/extractor";

// These may serve another path, but only with an option, or through a
// function, that suss doesn't look at. So it says that it doesn't know.
const UNSETTLED: ReadonlySet<string> = new Set([
  "express-openapi-validator",
  "express-urlrewrite",
  "i18next-http-middleware",
]);

const ADD_NO_ROUTE = [
  ...EXPRESS_MIDDLEWARE.map(({ versions }) => versions.library),
  "errorhandler",
  "express-async-handler",
].filter((name) => !UNSETTLED.has(name));

export const PACKAGES: Readonly<Record<string, PackageAdds>> = {
  ...Object.fromEntries(ADD_NO_ROUTE.map((name) => [name, "nothing"] as const)),
  "@apollo/server": "routes",
  "@as-integrations/express4": "routes",
  "@as-integrations/express5": "routes",
  "@bull-board/express": "routes",
  "@clerk/express": { under: "/__clerk" },
  "@trpc/server": "routes",
  "express-graphql": "routes",
  "express-openid-connect": "routes",
  "express-prom-bundle": "routes",
  "express-static-gzip": "routes",
  "graphql-http": "routes",
  "serve-favicon": { under: "/favicon.ico" },
  "serve-index": "routes",
  "serve-static": "routes",
  sirv: "routes",
  "swagger-ui-express": "routes",
  "webpack-hot-middleware": "routes",
};
