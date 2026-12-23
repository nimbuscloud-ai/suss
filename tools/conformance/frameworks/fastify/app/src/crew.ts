import type { FastifyInstance } from "fastify";

export async function crew(app: FastifyInstance) {
  app.addHook("onRequest", async (request, reply) => {
    if (request.headers["x-deck"] !== "bridge") {
      return reply.code(403).send({ error: "Come up to the bridge" });
    }
  });

  app.get("/", async () => ({ crew: ["ada", "grace"] }));

  app.get<{ Params: { name: string } }>("/:name", async (request, reply) => {
    if (request.params.name !== "ada") {
      return reply.notFound("Nobody by that name");
    }

    return { name: "ada", role: "captain" };
  });
}
