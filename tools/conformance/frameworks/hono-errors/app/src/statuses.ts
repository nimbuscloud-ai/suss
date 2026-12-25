import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

/** Statuses that are set before or after the line that sends the response. */
export const statuses = new Hono();

const accepted = createMiddleware(async (c, next) => {
  c.status(202);
  await next();
});

const teapot = createMiddleware(async (c, next) => {
  await next();
  c.res = new Response("short and stout", { status: 418 });
});

const tooLate = createMiddleware(async (c, next) => {
  await next();
  c.status(202);
});

statuses.get("/before-next", accepted, (c) => c.json({ ok: true }));

statuses.get("/replaced", accepted, (c) => c.json({ ok: true }, 201));

statuses.get("/new-response", teapot, (c) => c.json({ ok: true }));

// The response exists already, so the call changes nothing.
statuses.get("/too-late", tooLate, (c) => c.json({ ok: true }));

statuses.get("/redirect", (c) => {
  c.status(301);
  return c.redirect("/statuses/replaced");
});

statuses.get("/redirect-code", (c) => c.redirect("/statuses/replaced", 303));

statuses.get("/not-found", (c) => c.notFound());
