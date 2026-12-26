/**
 * What the guards NestJS publishes beside itself send for a request they
 * turn away, from the published source of each major the ranges cover.
 */

import { NEST_RAISES } from "./httpStatus.js";

import type { LibraryWrapper } from "@suss/extractor";

const PASSPORT = "@nestjs/passport";
const THROTTLER = "@nestjs/throttler";

export const NEST_GUARDS: readonly LibraryWrapper[] = [
  // `@UseGuards(AuthGuard("jwt"))`
  {
    module: PASSPORT,
    name: "AuthGuard",
    versions: { library: PASSPORT, versions: ">=7.0.0 <13.0.0" },
    refuses: [
      {
        when: "the request has no valid credentials",
        status: 401,
        raises: NEST_RAISES,
        statusFields: ["status"],
      },
    ],
    // The strategy for a provider such as Google sends the browser there,
    // and an exception from a strategy's `validate` may have any status.
    mayAlso: {
      because:
        "its passport strategy may redirect the request or throw an error",
    },
  },
  {
    module: THROTTLER,
    name: "ThrottlerGuard",
    versions: { library: THROTTLER, versions: ">=2.0.0 <7.0.0" },
    refuses: [
      {
        when: "the client has sent too many requests",
        status: 429,
        raises: [
          `${THROTTLER}.ThrottlerException`,
          "@nestjs/common.HttpException",
          "globalThis.Error",
        ],
        statusFields: ["status"],
      },
    ],
    turnedOffBy: ["SkipThrottle"],
  },
];
