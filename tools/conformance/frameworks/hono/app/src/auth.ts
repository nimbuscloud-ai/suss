import { createMiddleware } from "hono/factory";

export const requireToken = createMiddleware(async (c, next) => {
  if (!c.req.header("authorization")) {
    return c.json({ error: "sign in first" }, 401);
  }

  await next();
});
