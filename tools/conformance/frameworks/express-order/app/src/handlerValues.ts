import type { Express } from "express";

function loadItem(id: unknown) {
  if (id === "missing") {
    throw new Error("item missing");
  }
  return { id: String(id ?? "1") };
}

class Reply {
  status = 400;
}

class Created extends Reply {
  constructor() {
    super();
    this.status = 201;
  }
}

export function registerHandlerValues(app: Express) {
  // Status variable updated only inside an if.
  app.get("/if-status", (req, res) => {
    let code = 200;
    if (req.query.alt === "1") {
      code = 202;
    }
    res.status(code).json({ code });
  });

  // Status variable updated inside a loop.
  app.get("/loop-status", (req, res) => {
    let code = 200;
    const items = String(req.query.items ?? "")
      .split(",")
      .filter(Boolean);
    for (const item of items) {
      if (item === "warn") {
        code = 202;
      }
      if (item === "bad") {
        code = 422;
      }
    }
    res.status(code).json({ code });
  });

  // Default assignment on a status variable.
  app.get("/default-status", (req, res) => {
    let code = req.query.created === "1" ? 201 : 0;
    code = code || 200;
    res.status(code).json({ code });
  });

  // Status variable written twice unconditionally before use.
  app.get("/overwrite-status", (_req, res) => {
    let code = 400;
    code = 201;
    res.status(code).json({ code });
  });

  // Status variable overwritten in both arms of an if/else.
  app.get("/overwrite-both-arms", (req, res) => {
    let code = 500;
    if (req.query.mode === "new") {
      code = 201;
    } else {
      code = 200;
    }
    res.status(code).json({ code });
  });

  // Key variable written twice before a guard branch.
  app.get("/overwrite-key", (_req, res) => {
    let tier = "guest";
    tier = "member";
    if (tier === "guest") {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    res.status(200).json({ tier });
  });

  // Write in an arm that always ends does not leak past the if.
  app.get("/arm-ends", (req, res) => {
    let code = 200;
    if (req.headers["x-allow"] !== "1") {
      code = 403;
      res.status(code).json({ error: "denied" });
      return;
    }
    res.status(code).json({ ok: true });
  });

  // try and catch: catch preserves the earlier write.
  app.get("/try-catch", (req, res) => {
    let code = 500;
    try {
      loadItem(req.query.id);
      code = 200;
    } catch {
      // keeps 500
    }
    res.status(code).json({ code });
  });

  // try, catch, and finally: finally always wins.
  app.get("/try-finally", (req, res) => {
    let code = 500;
    try {
      loadItem(req.query.id);
      code = 200;
    } catch {
      code = 502;
    } finally {
      code = 202;
    }
    res.status(code).json({ code });
  });

  // Parent field overwritten in subclass constructor.
  app.get("/subclass-field", (_req, res) => {
    const reply = new Created();
    res.status(reply.status).json({ status: reply.status });
  });
}
