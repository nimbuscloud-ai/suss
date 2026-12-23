import type { FastifyInstance } from "fastify";

export async function oldPier(app: FastifyInstance) {
  app.get("/pier", async (_request, reply) => {
    return reply.redirect(301, "/timetable");
  });
}
