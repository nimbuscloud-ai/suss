import Fastify from "fastify";

import { crossScopePlugin } from "./cross-index.js";
import { registerPart1Handlers } from "./part1-handlers.js";
import { registerPart1Plugins } from "./part1-plugins.js";
import { registerPart2 } from "./part2-registrations.js";

export function buildApp() {
  const app = Fastify();
  registerPart1Plugins(app);
  registerPart1Handlers(app);
  registerPart2(app);
  app.register(crossScopePlugin, { prefix: "/cross-file" });
  return app;
}
