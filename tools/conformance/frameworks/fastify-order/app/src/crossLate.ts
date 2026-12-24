import type { FastifyPluginAsync } from "fastify";

export const crossLatePlugin: FastifyPluginAsync = async (instance) => {
  instance.get("/late", async () => ({ cross: "late" }));
};
