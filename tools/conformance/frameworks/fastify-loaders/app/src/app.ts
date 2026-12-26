import fs from "node:fs";
import path from "node:path";

import autoload from "@fastify/autoload";
import httpProxy from "@fastify/http-proxy";
import sensible from "@fastify/sensible";
import staticFiles from "@fastify/static";
import Fastify from "fastify";
import ticketDesk from "ticket-desk";

const port = Number(process.env.PORT ?? 3000);
const app = Fastify();

app.register(sensible);

app.get("/health", async () => ({ open: true }));

app.register(
  async (rooms) => {
    rooms.register(autoload, { dir: path.join(import.meta.dirname, "rooms") });
  },
  { prefix: "/rooms" },
);

const jobs = path.join(import.meta.dirname, "jobs");
for (const file of fs.readdirSync(jobs)) {
  app.register(import(path.join(jobs, file)), { prefix: "/jobs" });
}

app.register(staticFiles, {
  root: path.join(import.meta.dirname, "../public"),
  prefix: "/plans",
});

app.register(httpProxy, {
  upstream: `http://127.0.0.1:${port}`,
  prefix: "/v1",
  rewritePrefix: "/rooms",
});

app.register(ticketDesk, { prefix: "/tickets" });

await app.listen({ host: "127.0.0.1", port });
