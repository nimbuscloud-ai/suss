import type { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

function loadItem(id: string | undefined) {
  if (id === "missing") {
    throw new Error("item missing");
  }
  return { id: id ?? "1" };
}

class Reply {
  status: ContentfulStatusCode = 400;
}

class Created extends Reply {
  constructor() {
    super();
    this.status = 201;
  }
}

export function registerPart1Handlers(app: Hono) {
  app.get("/if-status", (c) => {
    let code: ContentfulStatusCode = 200;
    if (c.req.query("alt") === "1") {
      code = 202;
    }
    return c.json({ code }, code);
  });

  app.get("/loop-status", (c) => {
    let code: ContentfulStatusCode = 200;
    const items = (c.req.query("items") ?? "").split(",").filter(Boolean);
    for (const item of items) {
      if (item === "warn") {
        code = 202;
      }
      if (item === "bad") {
        code = 422;
      }
    }
    return c.json({ code }, code);
  });

  app.get("/default-status", (c) => {
    let code = c.req.query("created") === "1" ? 201 : 0;
    code = code || 200;
    return c.json({ code }, code as ContentfulStatusCode);
  });

  app.get("/overwrite-status", (c) => {
    let code: ContentfulStatusCode = 400;
    code = 201;
    return c.json({ code }, code);
  });

  app.get("/overwrite-both-arms", (c) => {
    let code: ContentfulStatusCode = 500;
    if (c.req.query("mode") === "new") {
      code = 201;
    } else {
      code = 200;
    }
    return c.json({ code }, code);
  });

  app.get("/overwrite-key", (c) => {
    let tier = "guest";
    tier = "member";
    if (tier === "guest") {
      return c.json({ error: "forbidden" }, 403);
    }
    return c.json({ tier }, 200);
  });

  app.get("/arm-ends", (c) => {
    let code: ContentfulStatusCode = 200;
    if (c.req.header("x-allow") !== "1") {
      code = 403;
      return c.json({ error: "denied" }, code);
    }
    return c.json({ ok: true }, code);
  });

  app.get("/try-catch", (c) => {
    let code: ContentfulStatusCode = 500;
    try {
      loadItem(c.req.query("id"));
      code = 200;
    } catch {
      // keeps 500
    }
    return c.json({ code }, code);
  });

  app.get("/try-finally", (c) => {
    let code: ContentfulStatusCode = 500;
    try {
      loadItem(c.req.query("id"));
      code = 200;
    } catch {
      code = 502;
    } finally {
      code = 202;
    }
    return c.json({ code }, code);
  });

  app.get("/subclass-field", (c) => {
    const reply = new Created();
    return c.json({ status: reply.status }, reply.status);
  });
}
