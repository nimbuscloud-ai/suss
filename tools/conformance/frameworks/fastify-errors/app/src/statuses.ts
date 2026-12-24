import { HttpError } from "./errors.js";

import type { FastifyInstance } from "fastify";
import type { Query } from "./errors.js";

/** Statuses that are set before the line that sends the response. */
export async function statuses(app: FastifyInstance) {
  app.get(
    "/hook",
    {
      preHandler: async (_request, reply) => {
        reply.code(202);
      },
    },
    async () => ({ ok: true }),
  );

  // redirect sends the status that was set, and 302 when none was.
  app.get("/redirect", async (_request, reply) => {
    reply.code(301);
    return reply.redirect("/statuses/hook");
  });

  app.get("/redirect-plain", async (_request, reply) =>
    reply.redirect("/statuses/hook"),
  );

  app.get("/redirect-code", async (_request, reply) =>
    reply.redirect("/statuses/hook", 303),
  );

  app.get("/header", (_request, reply) => {
    reply.code(201).header("location", "/statuses/hook").send({ ok: true });
  });
}

/** onSend runs for every response, so the status it sets is the one that goes out. */
export async function lateEvery(app: FastifyInstance) {
  app.addHook("onSend", async (_request, reply) => {
    reply.code(202);
  });

  app.get("/created", async (_request, reply) =>
    reply.code(201).send({ ok: true }),
  );

  app.get<{ Querystring: Query }>("/error", async (request) => {
    if (request.query.fail === "1") {
      throw new HttpError(404, "no such order");
    }
    return { ok: true };
  });
}

/** preSerialization runs only for a body that Fastify turns into JSON. */
export async function lateBody(app: FastifyInstance) {
  app.addHook("preSerialization", async (_request, reply, payload) => {
    reply.code(203);
    return payload;
  });

  app.get("/object", async () => ({ ok: true }));
  app.get("/text", async () => "ok");
}

/** An error in a late hook doesn't get to the error handler. */
export async function lateError(app: FastifyInstance) {
  app.setErrorHandler((_error, _request, reply) => {
    reply.code(418).send({ error: "teapot" });
  });
  app.addHook<{ Querystring: Query }>("onSend", async (request) => {
    if (request.query.fail === "1") {
      throw new HttpError(409, "changed meanwhile");
    }
  });

  app.get("/order", async () => ({ ok: true }));
}
