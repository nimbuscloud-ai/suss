import type { FastifyPluginAsync } from "fastify";

export const crossEarlyPlugin: FastifyPluginAsync = async (instance) => {
  instance.get("/early", async () => ({ cross: "early" }));
};
