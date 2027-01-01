/**
 * Whether the packages with a NestJS module register HTTP routes. A
 * package goes in the first list when its source never registers a
 * controller or route, and below it when it does. suss doesn't know about
 * any other package, so leave one out when its source doesn't settle it.
 */

import type { PackageAdds } from "@suss/extractor";

const ADD_NO_ROUTE = [
  "@nestjs-modules/mailer",
  "@nestjs/axios",
  "@nestjs/bull",
  "@nestjs/bullmq",
  "@nestjs/cache-manager",
  "@nestjs/common",
  "@nestjs/config",
  "@nestjs/cqrs",
  "@nestjs/event-emitter",
  "@nestjs/jwt",
  "@nestjs/microservices",
  "@nestjs/mongoose",
  "@nestjs/passport",
  "@nestjs/schedule",
  "@nestjs/sequelize",
  "@nestjs/terminus",
  "@nestjs/throttler",
  "@nestjs/typeorm",
  "@nestjs/websockets",
  "nest-winston",
  "nestjs-cls",
  "nestjs-kysely",
  "nestjs-pino",
];

export const PACKAGES: Readonly<Record<string, PackageAdds>> = {
  ...Object.fromEntries(ADD_NO_ROUTE.map((name) => [name, "nothing"] as const)),
  "@nestjs/graphql": { under: "/graphql", option: "path" },
  "@nestjs/serve-static": { under: "/", option: "serveRoot" },
};
