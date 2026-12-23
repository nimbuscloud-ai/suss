import fp from "fastify-plugin";

import type { preHandlerAsyncHookHandler } from "fastify";

declare module "fastify" {
  interface FastifyInstance {
    requireCaptain: preHandlerAsyncHookHandler;
  }
}

export default fp(async (app) => {
  app.decorate("requireCaptain", async (request, reply) => {
    if (!request.headers.authorization) {
      return reply.code(401).send({ error: "Captains only" });
    }
  });
});
