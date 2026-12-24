import fp from "fastify-plugin";

import {
  attachMember,
  checkMember,
  requireRole,
  requireToken,
} from "./guards.js";

import type { FastifyInstance } from "fastify";

export function registerOrderCases(app: FastifyInstance) {
  // Hook added AFTER a route in the same scope still runs for that route.
  app.register(
    async (instance) => {
      instance.get("/item", async () => ({ hook: "after" }));
      instance.addHook("preHandler", requireToken);
    },
    { prefix: "/hook-after" },
  );

  // Order among hooks for the same event matters.
  app.register(
    async (instance) => {
      instance.addHook("preHandler", requireToken);
      instance.addHook("preHandler", requireRole);
      instance.get("/item", async () => ({ ok: true }));
    },
    { prefix: "/hook-order" },
  );

  app.register(
    async (instance) => {
      instance.addHook("preHandler", attachMember);
      instance.addHook("preHandler", checkMember);
      instance.get("/item", async () => ({ ok: true }));
    },
    { prefix: "/hook-writer-ok" },
  );

  app.register(
    async (instance) => {
      instance.addHook("preHandler", checkMember);
      instance.addHook("preHandler", attachMember);
      instance.get("/item", async () => ({ ok: true }));
    },
    { prefix: "/hook-writer-reversed" },
  );

  // Plugin encapsulation: child inherits parent hooks; sibling does not see child hooks.
  app.register(
    async (parent) => {
      parent.get("/parent-item", async () => ({ scope: "parent" }));
      parent.addHook("preHandler", requireToken);

      parent.register(
        async (child) => {
          child.get("/item", async () => ({ scope: "child" }));
        },
        { prefix: "/child" },
      );

      parent.register(
        async (extra) => {
          extra.addHook("preHandler", requireRole);
          extra.get("/item", async () => ({ scope: "child-extra" }));
        },
        { prefix: "/child-extra" },
      );
    },
    { prefix: "/scoped" },
  );

  // fastify-plugin lifts a hook into the enclosing scope.
  app.register(
    async (parent) => {
      parent.get("/before", async () => ({ scope: "unwrapped-before" }));
      parent.register(
        fp(async (plugin) => {
          plugin.addHook("preHandler", requireRole);
        }),
      );
      parent.get("/after", async () => ({ scope: "unwrapped-after" }));
    },
    { prefix: "/unwrapped" },
  );

  // Conditional hooks under literal mount prefixes.
  app.register(
    async (instance) => {
      if (process.env.SKIP_COND_ON !== "1") {
        instance.addHook("preHandler", requireToken);
      }
      instance.get("/secret", async () => ({ cond: "on" }));
    },
    { prefix: "/cond-on" },
  );

  app.register(
    async (instance) => {
      if (process.env.ENABLE_COND_OFF === "1") {
        instance.addHook("preHandler", requireToken);
      }
      instance.get("/secret", async () => ({ cond: "off" }));
    },
    { prefix: "/cond-off" },
  );

  app.register(
    async (instance) => {
      if (process.env.DISABLE_GUARD !== "1") {
        instance.addHook("preHandler", requireToken);
      }
      instance.get("/secret", async () => ({ env: true }));
    },
    { prefix: "/cond-env" },
  );

  // setErrorHandler: applies before or after routes; last registered in scope wins; nearest scope wins.
  app.register(
    async (instance) => {
      instance.setErrorHandler((_err, _req, reply) => {
        reply.code(502).send({ error: "before" });
      });
      instance.get<{ Querystring: { fail?: string } }>("/item", async (req) => {
        if (req.query.fail === "1") {
          throw new Error("boom");
        }
        return { ok: true };
      });
    },
    { prefix: "/err-before" },
  );

  app.register(
    async (instance) => {
      instance.get<{ Querystring: { fail?: string } }>("/item", async (req) => {
        if (req.query.fail === "1") {
          throw new Error("boom");
        }
        return { ok: true };
      });
      instance.setErrorHandler((_err, _req, reply) => {
        reply.code(503).send({ error: "after" });
      });
    },
    { prefix: "/err-after" },
  );

  app.register(
    async (instance) => {
      instance.setErrorHandler((_err, _req, reply) => {
        reply.code(502).send({ error: "first" });
      });
      instance.get<{ Querystring: { fail?: string } }>("/item", async (req) => {
        if (req.query.fail === "1") {
          throw new Error("boom");
        }
        return { ok: true };
      });
      instance.setErrorHandler((_err, _req, reply) => {
        reply.code(503).send({ error: "second" });
      });
    },
    { prefix: "/err-override" },
  );

  app.register(
    async (parent) => {
      parent.setErrorHandler((_err, _req, reply) => {
        reply.code(502).send({ error: "parent" });
      });
      parent.get<{ Querystring: { fail?: string } }>(
        "/parent-item",
        async (req) => {
          if (req.query.fail === "1") {
            throw new Error("boom");
          }
          return { ok: true };
        },
      );
      parent.register(
        async (child) => {
          child.setErrorHandler((_err, _req, reply) => {
            reply.code(503).send({ error: "child" });
          });
          child.get<{ Querystring: { fail?: string } }>(
            "/item",
            async (req) => {
              if (req.query.fail === "1") {
                throw new Error("boom");
              }
              return { ok: true };
            },
          );
        },
        { prefix: "/child" },
      );
    },
    { prefix: "/err-nested" },
  );
}
