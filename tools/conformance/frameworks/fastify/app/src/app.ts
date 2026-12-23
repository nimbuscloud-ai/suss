import path from "node:path";

import autoload from "@fastify/autoload";
import sensible from "@fastify/sensible";
import Fastify from "fastify";

import { crew } from "./crew.js";
import { oldPier } from "./oldPier.js";
import { sailings } from "./sailings.js";
import session from "./session.js";

const app = Fastify();

app.register(sensible);
app.register(session);
app.register(sailings, { prefix: "/sailings" });
app.register(crew, { prefix: "/crew" });
app.register(oldPier);
app.register(autoload, { dir: path.join(import.meta.dirname, "routes") });

app.get("/health", async () => ({ ok: true }));

app.route({
  method: "GET",
  url: "/timetable",
  handler: async (_request, reply) => reply.code(200).send({ first: "07:00" }),
});

app.route({
  method: ["PUT", "PATCH"],
  url: "/notice",
  handler: async () => ({ saved: true }),
});

app.get<{ Querystring: { zone: number } }>(
  "/fares",
  {
    schema: {
      querystring: {
        type: "object",
        required: ["zone"],
        properties: { zone: { type: "integer" } },
      },
    },
  },
  async (request) => ({ price: request.query.zone * 2 }),
);

app.get("/forecast", async () => {
  throw new Error("The weather station is off");
});

app.get("/charts/*", async (_request, reply) => {
  reply.type("text/plain");
  return "Mind the rocks";
});

app.setNotFoundHandler((_request, reply) => {
  reply.code(404).send({ error: "No such page" });
});

app.setErrorHandler(
  (error: Error & { statusCode?: number }, _request, reply) => {
    reply.code(error.statusCode ?? 500).send({ error: error.message });
  },
);

app.listen({ port: Number(process.env.PORT ?? 3000), host: "127.0.0.1" });
