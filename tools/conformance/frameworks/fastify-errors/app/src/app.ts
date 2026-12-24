import sensible from "@fastify/sensible";
import Fastify from "fastify";

import { guarded, outer, writes } from "./handled.js";
import { ownNotFound, raised } from "./raised.js";
import { lateBody, lateError, lateEvery, statuses } from "./statuses.js";

export function buildApp() {
  const app = Fastify();
  app.register(sensible);
  app.register(raised, { prefix: "/raised" });
  app.register(ownNotFound, { prefix: "/own-not-found" });
  app.register(outer, { prefix: "/outer" });
  app.register(writes, { prefix: "/writes" });
  app.register(guarded, { prefix: "/guarded" });
  app.register(statuses, { prefix: "/statuses" });
  app.register(lateEvery, { prefix: "/late-every" });
  app.register(lateBody, { prefix: "/late-body" });
  app.register(lateError, { prefix: "/late-error" });
  return app;
}
