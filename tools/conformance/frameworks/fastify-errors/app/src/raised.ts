import { check, GoneError, NotFoundError } from "./errors.js";

import type { FastifyInstance } from "fastify";
import type { Query } from "./errors.js";

/** Errors a route throws or sends, with no error handler around it. */
export async function raised(app: FastifyInstance) {
  app.get<{ Querystring: Query }>("/plain", async (request) => {
    if (request.query.fail === "1") {
      throw new Error("no database");
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/own-status", async (request) => {
    if (request.query.fail === "1") {
      throw new NotFoundError();
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/status-before", async (request, reply) => {
    if (request.query.fail === "1") {
      reply.code(400);
      throw new Error("bad request");
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/changed", async (request) => {
    if (request.query.fail === "1") {
      const error = new NotFoundError();
      error.statusCode = 409;
      throw error;
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/argument", async (request) => {
    check(request.query.fail !== "1", new GoneError());
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/sent", (request, reply) => {
    if (request.query.fail === "1") {
      reply.send(new GoneError());
      return;
    }
    reply.code(201).send({ ok: true });
  });

  app.get<{ Querystring: Query }>("/library", async (request) => {
    if (request.query.fail === "1") {
      throw app.httpErrors.conflict();
    }
    return { ok: true };
  });

  app.get<{ Querystring: Query }>("/library-reply", async (request, reply) => {
    if (request.query.fail === "1") {
      return reply.notFound();
    }
    return { ok: true };
  });

  app.get("/not-found", (_request, reply) => {
    reply.callNotFound();
  });
}

/** The plugin has a handler of its own for a path that isn't found. */
export async function ownNotFound(app: FastifyInstance) {
  app.setNotFoundHandler((_request, reply) => {
    reply.code(410).send({ error: "gone" });
  });
  app.get("/not-found", (_request, reply) => {
    reply.callNotFound();
  });
}
