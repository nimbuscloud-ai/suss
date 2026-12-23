import type { FastifyPluginAsync } from "fastify";

const booked = new Set(["s1"]);

export const sailings: FastifyPluginAsync = async (app) => {
  app.get("/", async () => ({ sailings: ["s1", "s2"] }));

  app.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
    const { id } = request.params;
    if (id !== "s1" && id !== "s2") {
      return reply.code(404).send({ error: "No such sailing" });
    }

    return { id, leaves: "07:00" };
  });

  app.post<{ Body: { leaves: string } }>(
    "/",
    {
      preHandler: app.requireCaptain,
      schema: {
        body: {
          type: "object",
          required: ["leaves"],
          properties: { leaves: { type: "string" } },
        },
      },
    },
    async (request, reply) => {
      reply.status(201);
      return { id: "s3", leaves: request.body.leaves };
    },
  );

  app.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
    if (booked.has(request.params.id)) {
      throw app.httpErrors.conflict("People have booked this sailing");
    }

    return reply.code(204).send();
  });
};
