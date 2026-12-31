import { z } from "zod";

import {
  httpRouteDiscovery,
  routeHelperIndex,
  wrapperDiscovery,
} from "@suss/extractor";
import {
  nodeContentTypeWrites,
  nodeResponseTerminals,
  nodeStatusWrites,
} from "@suss/runtime-node";

import { SERVED_BESIDE } from "./servedBeside.js";

import type {
  ContentTypeWritePattern,
  DiscoveryPattern,
  HookValue,
  ParameterAddress,
  PatternPack,
  RouteHook,
  StatusWritePattern,
  TerminalPattern,
  UnreadSendPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

const METHODS = [
  ".get",
  ".post",
  ".put",
  ".delete",
  ".patch",
  ".head",
  ".options",
  ".all",
];

// A Fastify handler gets the reply second.
const REPLY: ParameterAddress = { parameterPosition: 1 };

/** Node's own response, which Fastify's reply has as `reply.raw`. */
function rawUnder(reply: ParameterAddress): ParameterAddress {
  return { ...reply, parameterProperty: "raw" };
}

/**
 * What a handler sends through Fastify's reply, and through Node's own
 * response under it. Nest on Fastify hands a handler the same reply
 * through `@Res()`, so its pack reads these at the parameter with that
 * role.
 */
// These methods return `reply`, so `reply.header(...).code(200).send(body)`
// sends the same response as it would without the header call.
const REPLY_HEADER_SETTERS = ["header", "type"];

export function fastifyReplyTerminals(
  reply: ParameterAddress,
): TerminalPattern[] {
  return [
    {
      // reply.code(N).send(body)
      kind: "response",
      match: {
        type: "parameterMethodCall",
        ...reply,
        methodChain: ["code", "send"],
        passThroughMethods: REPLY_HEADER_SETTERS,
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    {
      // reply.status(N).send(body), the alias for `code`
      kind: "response",
      match: {
        type: "parameterMethodCall",
        ...reply,
        methodChain: ["status", "send"],
        passThroughMethods: REPLY_HEADER_SETTERS,
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    {
      // reply.send(body): the status set before it, or 200
      kind: "response",
      match: {
        type: "parameterMethodCall",
        ...reply,
        methodChain: ["send"],
        passThroughMethods: REPLY_HEADER_SETTERS,
      },
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
        sendsWrittenStatus: true,
      },
    },
    {
      // reply.redirect(url) or reply.redirect(N, url). `minArgs` keeps
      // the URL in the one-argument form from being read as a status.
      kind: "response",
      match: {
        type: "parameterMethodCall",
        ...reply,
        methodChain: ["redirect"],
        passThroughMethods: REPLY_HEADER_SETTERS,
      },
      extraction: {
        statusCode: { from: "argument", position: 0, minArgs: 2 },
        defaultStatusCode: 302,
      },
    },
    ...nodeResponseTerminals(rawUnder(reply)),
  ];
}

/**
 * `reply.code(201)` on a line of its own sets the status of what the
 * handler sends or returns after it. Fastify keeps one status for the
 * reply and `reply.raw`: `code` writes `reply.raw.statusCode`, and
 * `send` sends that, so a write on either counts for a send on either.
 */
export function fastifyStatusWrites(
  reply: ParameterAddress,
): StatusWritePattern[] {
  return [
    {
      type: "parameterMethodCall",
      ...reply,
      method: "code",
      statusArgument: 0,
      passThroughMethods: REPLY_HEADER_SETTERS,
    },
    {
      type: "parameterMethodCall",
      ...reply,
      method: "status",
      statusArgument: 0,
      passThroughMethods: REPLY_HEADER_SETTERS,
    },
    { type: "parameterPropertyWrite", ...reply, property: "statusCode" },
    ...nodeStatusWrites(rawUnder(reply)),
  ];
}

/** The calls on Fastify's reply (and `reply.raw`) that set `Content-Type`. */
export function fastifyContentTypeWrites(
  reply: ParameterAddress,
): ContentTypeWritePattern[] {
  const passThroughMethods = [...REPLY_HEADER_SETTERS, "code", "status"];
  return [
    {
      type: "parameterMethodCall",
      ...reply,
      method: "type",
      mimeArgument: 0,
      passThroughMethods,
    },
    {
      type: "parameterMethodCall",
      ...reply,
      method: "header",
      nameArgument: 0,
      valueArgument: 1,
      passThroughMethods,
    },
    ...nodeContentTypeWrites(rawUnder(reply)),
  ];
}

/**
 * The ways a handler tells Fastify the reply goes out somewhere else, so
 * Fastify sends nothing for what the handler returns. A handler returns
 * or awaits the reply after sending it in a callback, and calls
 * `reply.hijack()`, or sets `reply.sent = true` on Fastify 4, before
 * sending through `reply.raw` itself.
 */
export function fastifyUnreadSends(
  reply: ParameterAddress,
): UnreadSendPattern[] {
  return [
    // return reply, return await reply
    { match: { type: "parameterReturn", ...reply } },
    // await reply;
    { match: { type: "parameterAwait", ...reply } },
    // reply.hijack()
    { match: { type: "parameterMethodCall", ...reply, method: "hijack" } },
    // reply.sent = true
    { match: { type: "parameterPropertyWrite", ...reply, property: "sent" } },
  ];
}

const APP = { importModule: "fastify", importNames: ["fastify", "default"] };

/**
 * throw httpErrors.notFound(). Fastify error libraries differ too much
 * to map a status here, so the throw does not record one.
 */
const THROWN: TerminalPattern = {
  kind: "throw",
  match: { type: "throwExpression" },
  extraction: {},
};

/** A hook that runs to its end without replying lets the request go on. */
const GOES_ON: TerminalPattern = {
  kind: "delegate",
  match: { type: "functionFallthrough" },
  extraction: {},
};

const MAY_REPLY = [...fastifyReplyTerminals(REPLY), THROWN, GOES_ON];
/** A hook that is given the payload returns it, or another in its place. */
const RETURNS_THE_PAYLOAD: TerminalPattern = {
  kind: "delegate",
  match: { type: "returnStatement" },
  extraction: {},
};

const MAY_THROW = [THROWN, RETURNS_THE_PAYLOAD, GOES_ON];
const AFTER_THE_REPLY = [GOES_ON];

/**
 * The hooks a route's options or `app.addHook()` can set, in the order
 * Fastify runs them. The first four run before the handler and can reply in its
 * place. The next ones run on the way out, where a throw still becomes
 * an error response, and the last run once the client has its response
 * or is gone. `onError` can't change what is sent either.
 */
const HOOKS_AS_LISTED: readonly RouteHook[] = [
  { option: "onRequest", continuationParam: 2, terminals: MAY_REPLY },
  { option: "preParsing", continuationParam: 3, terminals: MAY_REPLY },
  { option: "preValidation", continuationParam: 2, terminals: MAY_REPLY },
  { option: "preHandler", continuationParam: 2, terminals: MAY_REPLY },
  { option: "preSerialization", continuationParam: 3, terminals: MAY_THROW },
  { option: "onSend", continuationParam: 3, terminals: MAY_THROW },
  { option: "onError", continuationParam: 3, terminals: AFTER_THE_REPLY },
  { option: "onResponse", continuationParam: 2, terminals: AFTER_THE_REPLY },
  { option: "onTimeout", continuationParam: 2, terminals: AFTER_THE_REPLY },
  {
    option: "onRequestAbort",
    continuationParam: 1,
    terminals: AFTER_THE_REPLY,
  },
];

/**
 * Every method Fastify 4 and 5 put on a request and a reply. Any other
 * one is a plugin's, such as `request.jwtVerify()`, which throws a 401.
 * `callNotFound` is left out because it ends the request too.
 */
const HOOK_VALUES: readonly HookValue[] = [
  {
    parameter: 0,
    methods: [
      "compileValidationSchema",
      "getDecorator",
      "getValidationFunction",
      "setDecorator",
      "validateInput",
    ],
  },
  {
    parameter: 1,
    methods: [
      "code",
      "compileSerializationSchema",
      "getDecorator",
      "getHeader",
      "getHeaders",
      "getResponseTime",
      "getSerializationFunction",
      "hasHeader",
      "hasTrailer",
      "header",
      "headers",
      "hijack",
      "redirect",
      "removeHeader",
      "removeTrailer",
      "send",
      "serialize",
      "serializeInput",
      "serializer",
      "status",
      "trailer",
      "type",
      "writeEarlyHints",
    ],
  },
];

const HOOKS: readonly RouteHook[] = HOOKS_AS_LISTED.map((hook) => ({
  ...hook,
  values: HOOK_VALUES,
}));

const REGISTERS_UNREAD = [
  "register",
  "addHttpMethod",
  "setErrorHandler",
  "setNotFoundHandler",
];

/** The fastify pack takes no options, so the CLI refuses any key. */
export const optionsSchema = z.object({}).strict();

export type FastifyPackOptions = z.infer<typeof optionsSchema>;

export function fastifyFramework(
  _options: FastifyPackOptions = {},
): PatternPack {
  return {
    name: "fastify",
    protocol: "http",
    languages: ["typescript", "javascript"],
    servedBeside: SERVED_BESIDE,

    // The app factory is the package's default export and also its
    // `fastify` export, and both register routes the same way.
    discovery: [
      ...httpRouteDiscovery({
        ...APP,
        methods: METHODS,
        // app.get(url, { preHandler }, handler), or the handler in there too
        routeOptions: { position: 1, handler: ["handler"], hooks: HOOKS },
      }),
      ...wrapperDiscovery({
        ...APP,
        wraps: [
          {
            method: "addHook",
            targetPosition: 1,
            runs: "whereverWritten",
            events: { eventPosition: 0, hooks: HOOKS },
          },
        ],
      }),
      ...APP.importNames.map(
        (importName): DiscoveryPattern => ({
          // app.route({ method, url, handler })
          kind: "handler",
          match: {
            type: "registrationCall",
            importModule: "fastify",
            importName,
            registrationChain: [".route"],
          },
          routeOptions: {
            position: 0,
            method: "method",
            path: ["url", "path"],
            handler: ["handler"],
            hooks: HOOKS,
          },
          requiresImport: ["fastify"],
        }),
      ),
    ],

    registersUnread: REGISTERS_UNREAD,

    // app.register(orders, { prefix: "/v1" }), and app.register(fp(auth))
    plugins: {
      method: "register",
      targetPosition: 0,
      appParameter: 0,
      optionsPosition: 1,
      prefix: "prefix",
      sharedBy: "fastify-plugin",
      encapsulate: "encapsulate",
    },

    // Most of an app's methods return the app too. They're left out because
    // suss matches on the name alone, and other libraries have a `get`.
    words: { returnsReceiver: ["withTypeProvider"] },

    // A route a project helper registers is read from the helper's own
    // body, before extraction, and expanded at each call site.
    projectHelpers: routeHelperIndex({ ...APP, methods: METHODS }),

    terminals: [
      ...fastifyReplyTerminals(REPLY),
      THROWN,
      {
        // `return user`: Fastify sends the value as a 200 body. Without
        // `excludeCallReturns`, `return reply.send(...)` would match here
        // and again as the `send` terminal above.
        kind: "response",
        match: {
          type: "returnStatement",
          excludeCallReturns: true,
        },
        extraction: {
          defaultStatusCode: 200,
          sendsWrittenStatus: true,
        },
      },
    ],

    statusWrites: fastifyStatusWrites(REPLY),
    contentTypeWrites: fastifyContentTypeWrites(REPLY),

    unreadSends: fastifyUnreadSends(REPLY),

    inputMapping: {
      type: "positionalParams",
      params: [
        { position: 0, role: "request" },
        { position: 1, role: "reply" },
      ],
    },

    // Fastify puts all four parts on the request object, and a handler
    // reads a field of each by name.
    requestSpelling: {
      headers: { path: ["request", "headers"], saysWhichField: true },
      query: { path: ["request", "query"], saysWhichField: true },
      params: { path: ["request", "params"], saysWhichField: true },
      body: { path: ["request", "body"], saysWhichField: true },
    },
    requestMethod: [
      ["request", "method"],
      ["request", "raw", "method"],
    ],
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-fastify",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "npm", name: "fastify" }],
  reads: "Fastify handlers.",
};

export default fastifyFramework;
