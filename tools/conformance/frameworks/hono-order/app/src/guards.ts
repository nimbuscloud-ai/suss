import type { Context, Next } from "hono";

export async function requireToken(c: Context, next: Next) {
  if (c.req.header("x-token") !== "ok") {
    return c.json({ error: "token required" }, 401);
  }
  await next();
}

export async function requireRole(c: Context, next: Next) {
  if (c.req.header("x-role") !== "admin") {
    return c.json({ error: "admin role required" }, 403);
  }
  await next();
}

export async function lateGuard(c: Context, next: Next) {
  if (c.req.header("x-teapot") === "1") {
    return c.json({ error: "teapot" }, 418);
  }
  await next();
}

export async function attachMember(c: Context, next: Next) {
  if (c.req.header("x-member") === "ada") {
    c.set("member", "ada");
  }
  await next();
}
