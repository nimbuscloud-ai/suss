import type { FastifyPluginAsync } from "fastify";

const east: FastifyPluginAsync = async (app) => {
  app.get("/", async () => ({ paintings: 12 }));
};

export default east;
