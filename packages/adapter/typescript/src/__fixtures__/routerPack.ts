/**
 * A pack for a framework whose routes are calls on an app or a router,
 * with middleware, mounts and the project's own helpers, for tests of
 * what suss says about a call it read no route from.
 */

import {
  httpRouteDiscovery,
  routeHelperIndex,
  wrapperDiscovery,
} from "@suss/extractor";

import type { PatternPack } from "@suss/extractor";

const APP = { importModule: "express", importNames: ["default", "Router"] };
const METHODS = [".get", ".post", ".all"];

export const routerPack: PatternPack = {
  name: "shop-router",
  protocol: "http",
  languages: ["typescript", "javascript"],
  discovery: [
    ...httpRouteDiscovery({
      ...APP,
      methods: METHODS,
      mount: {
        method: "use",
        prefixPosition: 0,
        targetPosition: 1,
        servesOnlyMounted: ["Router"],
      },
    }),
    ...wrapperDiscovery({
      ...APP,
      wraps: [
        {
          method: "use",
          targetPosition: 0,
          continuationParam: 2,
          variadic: { pathCovers: "everythingBelow" },
          runs: "inOrder",
        },
        {
          method: "use",
          targetPosition: 0,
          continuationParam: 3,
          throwParam: 0,
          arity: 4,
          variadic: { pathCovers: "everythingBelow" },
          runs: "inOrder",
        },
      ],
    }),
  ],
  projectHelpers: routeHelperIndex({ ...APP, methods: METHODS }),
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["status", "json"],
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
  servedBeside: { inert: ["listen", "set"], packages: { helmet: "nothing" } },
};
