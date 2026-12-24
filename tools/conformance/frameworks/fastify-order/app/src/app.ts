import Fastify from "fastify";

import { crossScopePlugin } from "./crossIndex.js";
import { registerHandlerValues } from "./handlerValues.js";
import { registerPluginVariables } from "./pluginVariables.js";
import { registerOrderCases } from "./registrationOrder.js";

export function buildApp() {
  const app = Fastify();
  registerPluginVariables(app);
  registerHandlerValues(app);
  registerOrderCases(app);
  app.register(crossScopePlugin, { prefix: "/cross-file" });
  return app;
}
