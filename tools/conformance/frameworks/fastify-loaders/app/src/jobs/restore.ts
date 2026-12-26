import type { FastifyPluginAsync } from "fastify";

const restore: FastifyPluginAsync = async (app) => {
  app.post("/restore", async (_request, reply) => {
    reply.code(202);
    return { queued: true };
  });
};

export default restore;
