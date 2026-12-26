/**
 * What serves requests on a Fastify app besides the routes suss reads:
 * the plugins of other packages, and the methods of an app that can't
 * add a route. A plugin of the project itself is followed. One that
 * suss can't follow may serve any path under its prefix.
 */

import { PACKAGES } from "./packages.js";

import type { ServedBesideDeclaration } from "@suss/extractor";

/** The app's own methods and values in Fastify 4 and 5, without the ones that register something. */
const INERT = [
  "addConstraintStrategy",
  "addContentTypeParser",
  "addHook",
  "addHttpMethod",
  "addresses",
  "addSchema",
  "after",
  "childLoggerFactory",
  "close",
  "decorate",
  "decorateReply",
  "decorateRequest",
  "defaultTextParser",
  "errorHandler",
  "findRoute",
  "getDecorator",
  "getDefaultJsonParser",
  "getSchema",
  "getSchemas",
  "hasConstraintStrategy",
  "hasContentTypeParser",
  "hasDecorator",
  "hasPlugin",
  "hasReplyDecorator",
  "hasRequestDecorator",
  "hasRoute",
  "initialConfig",
  "inject",
  "listen",
  "listeningOrigin",
  "log",
  "pluginName",
  "prefix",
  "printPlugins",
  "printRoutes",
  "ready",
  "removeAllContentTypeParsers",
  "removeContentTypeParser",
  "serializerCompiler",
  "setChildLoggerFactory",
  "setErrorHandler",
  "setGenReqId",
  "setNotFoundHandler",
  "setReplySerializer",
  "setSchemaController",
  "setSchemaErrorFormatter",
  "setSerializerCompiler",
  "setValidatorCompiler",
  "supportedMethods",
  "validatorCompiler",
  "version",
  "withTypeProvider",
];

export const SERVED_BESIDE: ServedBesideDeclaration = {
  inert: INERT,
  servingCalls: [
    { module: "@fastify/static", names: ["default"], by: "static" },
    { module: "@fastify/http-proxy", names: ["default"], by: "proxy" },
    // Sends a 204 for every OPTIONS request, whether or not a route is there.
    {
      module: "@fastify/cors",
      names: ["default"],
      by: "middleware",
      methods: ["OPTIONS"],
    },
  ],
  packages: PACKAGES,
  // Fastify adds a HEAD route for every GET route. It doesn't respond to
  // OPTIONS unless a route or a plugin does.
  otherMethods: {
    headOnGet: { library: "fastify", versions: ">=4.0.0 <6.0.0" },
  },
};
