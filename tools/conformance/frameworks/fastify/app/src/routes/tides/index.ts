import type { FastifyPluginAsync } from "fastify";

const tides: FastifyPluginAsync = async (app) => {
  app.get("/", async () => ({ high: "11:42" }));
};

export default tides;
