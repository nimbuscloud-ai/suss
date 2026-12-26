/**
 * Whether the packages with a plugin for Fastify register routes. A
 * package goes in the first list when its source never registers one,
 * and below it when it does. When the source shows the path, or the
 * option that sets it, the entry has that too. suss doesn't know about
 * any other package, so leave one out when its source doesn't settle it.
 * All of them were read in their latest version of 2026-12-26.
 */

import type { PackageAdds } from "@suss/extractor";

const ADD_NO_ROUTE = [
  "@fastify/accepts",
  "@fastify/accepts-serializer",
  "@fastify/auth",
  "@fastify/awilix",
  "@fastify/basic-auth",
  "@fastify/bearer-auth",
  "@fastify/caching",
  "@fastify/circuit-breaker",
  "@fastify/compress",
  "@fastify/cookie",
  "@fastify/csrf-protection",
  "@fastify/elasticsearch",
  "@fastify/env",
  "@fastify/etag",
  "@fastify/express",
  "@fastify/flash",
  "@fastify/formbody",
  "@fastify/funky",
  "@fastify/helmet",
  "@fastify/hotwire",
  "@fastify/jwt",
  "@fastify/kafka",
  "@fastify/middie",
  "@fastify/mongodb",
  "@fastify/multipart",
  "@fastify/mysql",
  "@fastify/otel",
  "@fastify/passport",
  "@fastify/postgres",
  "@fastify/rate-limit",
  "@fastify/redis",
  "@fastify/reply-from",
  "@fastify/request-context",
  "@fastify/response-validation",
  "@fastify/routes",
  "@fastify/routes-stats",
  "@fastify/schedule",
  "@fastify/secure-session",
  "@fastify/sensible",
  "@fastify/session",
  "@fastify/sse",
  "@fastify/throttle",
  "@fastify/url-data",
  "@fastify/view",
  "@fastify/websocket",
  "@fastify/zipkin",
  "fastify-raw-body",
];

export const PACKAGES: Readonly<Record<string, PackageAdds>> = {
  ...Object.fromEntries(ADD_NO_ROUTE.map((name) => [name, "nothing"] as const)),
  "@fastify/autoload": "routes",
  "@fastify/nextjs": { under: "/_next" },
  "@fastify/swagger-ui": { under: "/documentation", option: "routePrefix" },
  "@fastify/vite": "routes",
  "@scalar/fastify-api-reference": {
    under: "/reference",
    option: "routePrefix",
  },
  "@trpc/server": "routes",
  "fastify-healthcheck": { under: "/health", option: "healthcheckUrl" },
  "fastify-metrics": { under: "/metrics", option: "endpoint" },
  "fastify-openapi-glue": "routes",
  mercurius: { under: "/graphql", option: "path" },
  // These three register a route only when the option is set.
  "@fastify/oauth2": { option: "startRedirectPath" },
  "@fastify/swagger": { option: "exposeRoute" },
  "@fastify/under-pressure": { option: "exposeStatusRoute" },
};
