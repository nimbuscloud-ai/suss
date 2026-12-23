import fastifyFramework from "@suss/packs/fastify";

import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";
import { withSecondRoute } from "./second.js";

import type { Import, Language } from "../../language.js";
import type { CallUse, Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";
import type { SendError } from "./second.js";

const LIBRARY = packageFiles(
  "fastify",
  `
declare namespace fastify {
  export interface FastifyRequest {
    headers: Record<string, string | undefined>;
    query: any;
    params: any;
    body: any;
  }
  export interface FastifyReply {
    code(status: number): FastifyReply;
    status(status: number): FastifyReply;
    send(payload?: unknown): FastifyReply;
  }
  export interface HookHandlerDoneFunction { (error?: Error): void; }
  export interface RouteHandler { (request: FastifyRequest, reply: FastifyReply): unknown; }
  export interface onRequestHookHandler { (request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction): void; }
  export interface FastifyPluginAsync { (instance: FastifyInstance, options: {}): Promise<void>; }
  export interface FastifyInstance {
    get(path: string, handler: RouteHandler): FastifyInstance;
    addHook(name: "onRequest", hook: onRequestHookHandler): FastifyInstance;
    setErrorHandler(handler: (error: Error, request: FastifyRequest, reply: FastifyReply) => unknown): FastifyInstance;
    register(plugin: FastifyPluginAsync, options?: { prefix?: string }): FastifyInstance;
  }
  export const fastify: typeof import("fastify");
}
declare function fastify(options?: {}): fastify.FastifyInstance;
export = fastify;
`,
);

const FASTIFY: Import = { from: "fastify", whole: "Fastify" };

function types(...names: readonly string[]): Import[] {
  return [{ from: "fastify", names, typeOnly: true }];
}

const HOOK: CallUse = {
  kind: "call",
  on: "app",
  method: "addHook",
  args: (guard) => `"onRequest", ${guard}`,
  takes: "middleware",
};

const FAILED: CallUse = {
  kind: "call",
  on: "app",
  method: "setErrorHandler",
  args: (failed) => failed,
  takes: "failed",
};

const sendError: SendError = (reply, status) =>
  `${reply}.code(${status}).send({ error: "no id" })`;

function fastifyParts(language: Language): Parts {
  const typed = (list: string, withTypes: string) =>
    language.name === "typescript" ? withTypes : list;
  const forward = typed(
    "(request, reply)",
    "(request: FastifyRequest, reply: FastifyReply)",
  );
  const forwardHook = typed(
    "(request, reply, done)",
    "(request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction)",
  );
  return {
    language,
    library: LIBRARY,
    main: "index",
    order: ROUTE_ORDER,
    objects: {
      app: {
        kind: "made",
        name: "app",
        value: "Fastify()",
        imports: [FASTIFY],
        type: "FastifyInstance",
        typeImports: types("FastifyInstance"),
      },
      // A plugin is what Fastify has for a router: the routes it adds get its prefix.
      router: {
        kind: "function",
        name: "shop",
        imports: types("FastifyInstance"),
        type: "FastifyPluginAsync",
        typeImports: types("FastifyPluginAsync"),
        func: {
          isAsync: true,
          parameters: [{ name: "instance", type: "FastifyInstance" }],
          body: ({ ref }) => `instance.get("/items", ${ref.handler});`,
        },
        needs: ["handler"],
        wrapped: `return async ${typed("(instance)", "(instance: FastifyInstance)")} => other(instance, {});`,
        wrappedImports: types("FastifyInstance"),
      },
      request: {
        kind: "given",
        ref: "request",
        type: "FastifyRequest",
        typeImports: types("FastifyRequest"),
        usage: {
          inside: "handler",
          use: (request) => `${request}.query.id`,
          gives: "a value",
        },
      },
      response: {
        kind: "given",
        ref: "reply",
        type: "FastifyReply",
        typeImports: types("FastifyReply"),
        usage: {
          inside: "handler",
          use: (reply) => sendError(reply, "400"),
          gives: "a value",
          method: {
            name: "code",
            use: (code) => `${code}(400).send({ error: "no id" })`,
          },
        },
      },
      next: {
        kind: "given",
        ref: "done",
        type: "HookHandlerDoneFunction",
        typeImports: types("HookHandlerDoneFunction"),
        usage: {
          inside: "middleware",
          use: (done) => `${done}()`,
          gives: "nothing",
          method: {
            name: "go",
            use: (go) => `${go}()`,
            bound: (done) => `${done}.bind(null)`,
          },
        },
      },
      handler: {
        kind: "function",
        name: "items",
        imports: types("FastifyReply", "FastifyRequest"),
        type: "RouteHandler",
        typeImports: types("RouteHandler"),
        func: {
          isAsync: true,
          parameters: [
            { name: "request", type: "FastifyRequest" },
            { name: "reply", type: "FastifyReply" },
          ],
          body: ({ ref, use }) => `if (!${use.request}) {
  return ${use.response};
}
return ${ref.response}.code(200).send({ id: 1 });`,
        },
        wrapped: `return ${forward} => other(request, reply);`,
        wrappedImports: types("FastifyReply", "FastifyRequest"),
      },
      middleware: {
        kind: "function",
        name: "guard",
        imports: types(
          "FastifyReply",
          "FastifyRequest",
          "HookHandlerDoneFunction",
        ),
        type: "onRequestHookHandler",
        typeImports: types("onRequestHookHandler"),
        func: {
          parameters: [
            { name: "request", type: "FastifyRequest" },
            { name: "reply", type: "FastifyReply" },
            { name: "done", type: "HookHandlerDoneFunction" },
          ],
          body: ({ use }) => `if (!request.headers.authorization) {
  reply.code(401).send({ error: "no session" });
  return;
}
${use.next};`,
        },
        wrapped: `return ${forwardHook} => other(request, reply, done);`,
        wrappedImports: types(
          "FastifyReply",
          "FastifyRequest",
          "HookHandlerDoneFunction",
        ),
      },
    },
    fixed: {
      failed: {
        kind: "function",
        name: "failed",
        imports: [],
        func: {
          parameters: [
            { name: "error" },
            { name: "request" },
            { name: "reply" },
          ],
          body: () => `reply.code(500).send({ error: "failed" });`,
        },
      },
    },
    uses: [
      HOOK,
      {
        kind: "call",
        on: "app",
        method: "get",
        args: (items) => `"/items", ${items}`,
        takes: "handler",
        isBoundable: true,
      },
      FAILED,
    ],
    usesWith: {
      router: [
        HOOK,
        {
          kind: "statement",
          text: ({ ref }) =>
            `${ref.app}.register(${ref.router}, { prefix: "/shop" });`,
        },
        FAILED,
      ],
    },
  };
}

export function fastifySeed(language: Language): ProgramSeed {
  return {
    pack: "fastify",
    parts: withSecondRoute(fastifyParts(language), sendError),
    read: typescriptReader(() => [fastifyFramework()]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
  };
}
