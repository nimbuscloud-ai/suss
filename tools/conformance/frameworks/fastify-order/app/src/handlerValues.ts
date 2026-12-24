import type { FastifyInstance } from "fastify";

function loadItem(id: unknown) {
  if (id === "missing") {
    throw new Error("item missing");
  }
  return { id: String(id ?? "1") };
}

class Reply {
  status = 400;
}

class Created extends Reply {
  constructor() {
    super();
    this.status = 201;
  }
}

export function registerHandlerValues(app: FastifyInstance) {
  app.get<{ Querystring: { alt?: string } }>(
    "/if-status",
    async (req, reply) => {
      let code = 200;
      if (req.query.alt === "1") {
        code = 202;
      }
      return reply.code(code).send({ code });
    },
  );

  app.get<{ Querystring: { items?: string } }>(
    "/loop-status",
    async (req, reply) => {
      let code = 200;
      const items = (req.query.items ?? "").split(",").filter(Boolean);
      for (const item of items) {
        if (item === "warn") {
          code = 202;
        }
        if (item === "bad") {
          code = 422;
        }
      }
      return reply.code(code).send({ code });
    },
  );

  app.get<{ Querystring: { created?: string } }>(
    "/default-status",
    async (req, reply) => {
      let code = req.query.created === "1" ? 201 : 0;
      code = code || 200;
      return reply.code(code).send({ code });
    },
  );

  app.get("/overwrite-status", async (_req, reply) => {
    let code = 400;
    code = 201;
    return reply.code(code).send({ code });
  });

  app.get<{ Querystring: { mode?: string } }>(
    "/overwrite-both-arms",
    async (req, reply) => {
      let code = 500;
      if (req.query.mode === "new") {
        code = 201;
      } else {
        code = 200;
      }
      return reply.code(code).send({ code });
    },
  );

  app.get("/overwrite-key", async (_req, reply) => {
    let tier = "guest";
    tier = "member";
    if (tier === "guest") {
      return reply.code(403).send({ error: "forbidden" });
    }
    return reply.code(200).send({ tier });
  });

  app.get("/arm-ends", async (req, reply) => {
    let code = 200;
    if (req.headers["x-allow"] !== "1") {
      code = 403;
      return reply.code(code).send({ error: "denied" });
    }
    return reply.code(code).send({ ok: true });
  });

  app.get<{ Querystring: { id?: string } }>(
    "/try-catch",
    async (req, reply) => {
      let code = 500;
      try {
        loadItem(req.query.id);
        code = 200;
      } catch {
        // keeps 500
      }
      return reply.code(code).send({ code });
    },
  );

  app.get<{ Querystring: { id?: string } }>(
    "/try-finally",
    async (req, reply) => {
      let code = 500;
      try {
        loadItem(req.query.id);
        code = 200;
      } catch {
        code = 502;
      } finally {
        code = 202;
      }
      return reply.code(code).send({ code });
    },
  );

  app.get("/subclass-field", async (_req, reply) => {
    const created = new Created();
    return reply.code(created.status).send({ status: created.status });
  });
}
