/**
 * Whether the packages an Express app is handed something from serve
 * routes. A package goes in the first list when its source sends a
 * response only to refuse a request, and in the second when it sends one
 * for a path of its own. suss doesn't know about any other package, so
 * leave one out when its source doesn't settle it. All of them were read
 * in their latest version of 2026-12-26.
 */

import type { PackageAdds } from "@suss/extractor";

const ADD_NO_ROUTE = [
  "body-parser",
  "compression",
  "connect-flash",
  "connect-timeout",
  "cookie-parser",
  "cookie-session",
  "csurf",
  "errorhandler",
  "express",
  "express-async-handler",
  "express-basic-auth",
  "express-fileupload",
  "express-jwt",
  "express-mongo-sanitize",
  "express-rate-limit",
  "express-session",
  "express-slow-down",
  "express-useragent",
  "express-validator",
  "express-winston",
  "graphql-upload",
  "helmet",
  "hpp",
  "method-override",
  "morgan",
  "multer",
  "passport",
  "pino-http",
  "response-time",
  "xss-clean",
];

export const PACKAGES: Readonly<Record<string, PackageAdds>> = {
  ...Object.fromEntries(ADD_NO_ROUTE.map((name) => [name, "nothing"] as const)),
  "@apollo/server": "routes",
  "@as-integrations/express4": "routes",
  "@as-integrations/express5": "routes",
  "@bull-board/express": "routes",
  "@trpc/server": "routes",
  "express-graphql": "routes",
  "graphql-http": "routes",
  "serve-favicon": { under: "/favicon.ico" },
  "serve-index": "routes",
  "swagger-ui-express": "routes",
};
