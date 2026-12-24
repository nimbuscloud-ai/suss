import { ConflictError, HttpError } from "./errors.js";

import type { FastifyError, FastifyInstance } from "fastify";
import type { Query } from "./errors.js";

async function inner(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ConflictError) {
      reply.code(409).send({ error: "conflict" });
      return;
    }
    throw error;
  });

  app.get<{ Querystring: Query }>("/conflict", async (request) => {
    if (request.query.fail === "1") {
      throw new ConflictError();
    }
    return { ok: true };
  });

  // The handler above throws this one again, and the handler of the
  // plugin around it gets it.
  app.get<{ Querystring: Query }>("/other", async (request) => {
    if (request.query.fail === "1") {
      throw new HttpError(404, "no such order");
    }
    return { ok: true };
  });
}

export async function outer(app: FastifyInstance) {
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    reply.code(error.statusCode ?? 503).send({ error: error.message });
  });

  app.get<{ Querystring: Query }>("/http", async (request) => {
    if (request.query.fail === "1") {
      throw new HttpError(404, "no such order");
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/plain", async (request) => {
    if (request.query.fail === "1") {
      throw new Error("no database");
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>(
    "/route-handler",
    {
      errorHandler: (_error, _request, reply) => {
        reply.code(418).send({ error: "teapot" });
      },
    },
    async (request) => {
      if (request.query.fail === "1") {
        throw new Error("no database");
      }
      return { ok: true };
    },
  );

  app.register(inner, { prefix: "/inner" });
}

export async function writes(app: FastifyInstance) {
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    error.statusCode = 422;
    reply.code(error.statusCode).send({ error: error.message });
  });

  app.get<{ Querystring: Query }>("/order", async (request) => {
    if (request.query.fail === "1") {
      throw new HttpError(404, "no such order");
    }
    return { ok: true };
  });
}

// The hook throws, and the plugin's error handler gets it.
export async function guarded(app: FastifyInstance) {
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    reply.code(error.statusCode ?? 503).send({ error: error.message });
  });
  app.addHook("onRequest", async (request) => {
    if (request.headers["x-token"] !== "ok") {
      throw new HttpError(401, "token required");
    }
  });
  app.get("/order", async () => ({ ok: true }));
}
