import fp from "fastify-plugin";

import { requireToken } from "./guards.js";

export const crossGuardPlugin = fp(async (instance) => {
  instance.addHook("preHandler", requireToken);
});
