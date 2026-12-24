import { crossEarlyPlugin } from "./cross-early.js";
import { crossGuardPlugin } from "./cross-guard.js";
import { crossLatePlugin } from "./cross-late.js";

import type { FastifyPluginAsync } from "fastify";

export const crossScopePlugin: FastifyPluginAsync = async (instance) => {
  instance.register(crossEarlyPlugin);
  instance.register(crossGuardPlugin);
  instance.register(crossLatePlugin);
};
