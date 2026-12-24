import { crossEarlyPlugin } from "./crossEarly.js";
import { crossGuardPlugin } from "./crossGuard.js";
import { crossLatePlugin } from "./crossLate.js";

import type { FastifyPluginAsync } from "fastify";

export const crossScopePlugin: FastifyPluginAsync = async (instance) => {
  instance.register(crossEarlyPlugin);
  instance.register(crossGuardPlugin);
  instance.register(crossLatePlugin);
};
